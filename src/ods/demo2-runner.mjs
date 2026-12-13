// Browser- and Node-testable runner for ODS Demo 2 (Stage 1 single-org and
// Stage 2 two-org cross-BOM/BOP discrepancy checks).

import { canonicalJson } from '../farmbot/agent/canonical.mjs';
import { compileCheck } from '../farmbot/agent/compile.mjs';
import { collectFindings } from '../farmbot/agent/index.mjs';
import { nodeProperties } from '../farmbot/agent/values.mjs';
import { parseRelationshipEndpoints } from '../farmbot/ontology-relationships.mjs';
import { SEED_FORMAT, sha256Hex } from '../farmbot/seed-digest.mjs';
import { buildSeedStatements, loadSeed } from '../farmbot/seed-load.mjs';
import {
  ABSENCE_RULES,
  buildDerivedGraphData,
  parseMapping,
  PER_ORGANIZATION_ONLY_RULES,
} from '../../ods/demo2/lib/cross-org-core.mjs';

const TEXT_DECODER = new TextDecoder();
const TEXT_ENCODER = new TextEncoder();

/**
 * Verify bytes against an expected SHA-256 hex digest using Web Crypto.
 *
 * @param {Uint8Array} bytes
 * @param {string} expectedSha256
 * @param {string} label
 * @returns {Promise<string>}
 */
async function requireDigest(bytes, expectedSha256, label) {
  const actual = await sha256Hex(bytes);
  if (actual !== expectedSha256) {
    throw new Error(
      `digest mismatch for ${label}: actual sha256:${actual}, expected sha256:${expectedSha256}`,
    );
  }
  return actual;
}

/**
 * Run Demo 2 Stage 1 (one organization's BOM/BOP findings) in browser or Node.
 *
 * @param {{
 *   engine: any,
 *   relate: { openRelateDb: () => any, executeWire: (db: any, query: string, params: Record<string, unknown> | null) => any },
 *   ontology: string,
 *   checks: Record<string, any>,
 *   seedBytes: Uint8Array,
 *   expectedSeedSha256: string,
 *   partSourcesBytes: Uint8Array,
 *   expectedPartSourcesSha256: string,
 * }} options
 */
export async function runDemo2Stage1Browser(options) {
  const { engine, relate, ontology, checks, seedBytes, expectedSeedSha256, partSourcesBytes, expectedPartSourcesSha256 } = options;
  const seedSha256 = await requireDigest(seedBytes, expectedSeedSha256, 'org-a seed');
  const seed = JSON.parse(TEXT_DECODER.decode(seedBytes));
  await requireDigest(partSourcesBytes, expectedPartSourcesSha256, 'org-a part-sources');
  const partSources = JSON.parse(TEXT_DECODER.decode(partSourcesBytes));

  const db = relate.openRelateDb();
  try {
    loadSeed(db, buildSeedStatements(seed, parseRelationshipEndpoints(ontology)));
    const findings = collectFindings({
      engine,
      ontology,
      checks,
      seed: { bytes: seedBytes.byteLength, digest: `${SEED_FORMAT} sha256:${seedSha256}` },
      sources: partSources.sources,
      execute(query, params) {
        const result = relate.executeWire(db, query, params);
        if (result.error) throw new Error(result.error);
        return result.rows ?? [];
      },
    });
    const findingsSha256 = await sha256Hex(TEXT_ENCODER.encode(canonicalJson(findings)));
    return {
      seedSha256,
      findingsSha256,
      findings,
    };
  } finally {
    if (typeof db.free === 'function') db.free();
  }
}

/**
 * Run Demo 2 Stage 2 (two-organization cross-BOM/BOP comparison with explicit
 * part-ID mapping) in browser or Node.
 *
 * @param {{
 *   engine: any,
 *   relate: { openRelateDb: () => any, executeWire: (db: any, query: string, params: Record<string, unknown> | null) => any },
 *   ontology: string,
 *   checks: Record<string, any>,
 *   partsIntent: any,
 *   orgA: { id: string, dataset: string, seedBytes: Uint8Array, expectedSeedSha256: string, partSourcesBytes: Uint8Array, partSourcesSha256: string, exportBytes: Uint8Array, exportSha256: string },
 *   orgB: { id: string, dataset: string, seedBytes: Uint8Array, expectedSeedSha256: string, partSourcesBytes: Uint8Array, partSourcesSha256: string, exportBytes: Uint8Array, exportSha256: string },
 *   mappingPath: string,
 *   mappingBytes: Uint8Array,
 *   expectedMappingSha256: string,
 *   expectedDerivedSha256: string,
 * }} options
 */
export async function runDemo2Stage2Browser(options) {
  const {
    engine,
    relate,
    ontology,
    checks,
    partsIntent,
    orgA,
    orgB,
    mappingPath,
    mappingBytes,
    expectedMappingSha256,
    expectedDerivedSha256,
  } = options;

  const mappingSha256 = await requireDigest(mappingBytes, expectedMappingSha256, mappingPath);
  const mapping = parseMapping(TEXT_DECODER.decode(mappingBytes));
  const endpoints = parseRelationshipEndpoints(ontology);
  const partsCompiled = compileCheck(engine, ontology, partsIntent);
  const partsQuery = {
    intent: 'ods/demo2/intents/stage2-parts.json',
    cypher: partsCompiled.query,
    params: partsCompiled.params,
  };

  const runOrg = async (org) => {
    const partSourcesSha256 = await requireDigest(org.partSourcesBytes, org.partSourcesSha256, `${org.id} part-sources`);
    const exportSha256 = await requireDigest(org.exportBytes, org.exportSha256, `${org.id} export`);
    const partSources = JSON.parse(TEXT_DECODER.decode(org.partSourcesBytes));
    const graphSha = await requireDigest(org.seedBytes, org.expectedSeedSha256, `${org.id} seed`);
    const seed = JSON.parse(TEXT_DECODER.decode(org.seedBytes));
    const db = relate.openRelateDb();
    try {
      loadSeed(db, buildSeedStatements(seed, endpoints));
      const execute = (query, params) => {
        const result = relate.executeWire(db, query, params);
        if (result.error) throw new Error(result.error);
        return result.rows ?? [];
      };
      const findings = collectFindings({
        engine,
        ontology,
        checks,
        execute,
        seed: { bytes: org.seedBytes.byteLength, digest: `${SEED_FORMAT} sha256:${graphSha}` },
        sources: partSources.sources,
      });
      const rows = execute(partsQuery.cypher, partsQuery.params);
      const parts = new Map();
      for (const row of rows) {
        const properties = nodeProperties(row.part);
        if (typeof properties.id !== 'string' || parts.has(properties.id)) {
          throw new Error(`${org.dataset}: repeated or missing part id ${String(properties.id)}`);
        }
        parts.set(properties.id, {
          name: String(properties.name),
          quantity_standard: properties.quantity_standard ?? null,
          quantity_xl: properties.quantity_xl ?? null,
        });
      }
      const ruleQueries = {};
      for (const rule of findings.rules) {
        ruleQueries[rule.id] = rule.intents.map((file) => {
          const compiled = compileCheck(engine, ontology, checks[file]);
          return {
            intent: `farmbot/checks/${file}`,
            cypher: compiled.query,
            params: compiled.params,
          };
        });
      }
      const findingsSha = await sha256Hex(TEXT_ENCODER.encode(canonicalJson(findings)));
      return {
        id: org.id,
        dataset: org.dataset,
        digests: {
          graph: graphSha,
          partSources: partSourcesSha256,
          export: exportSha256,
          findings: findingsSha,
        },
        parts,
        sources: partSources.sources,
        partsQuery,
        ruleQueries,
        findings,
      };
    } finally {
      if (typeof db.free === 'function') db.free();
    }
  };

  const asIs = await runOrg(orgA);
  const toBe = await runOrg(orgB);

  const derived = buildDerivedGraphData({
    mapping: { path: mappingPath, sha256: mappingSha256, entries: mapping.entries },
    asIs,
    toBe,
  });
  const derivedGraphSha256 = await sha256Hex(TEXT_ENCODER.encode(derived.text));
  if (derivedGraphSha256 !== expectedDerivedSha256) {
    throw new Error(
      `derived graph digest mismatch: actual sha256:${derivedGraphSha256}, expected sha256:${expectedDerivedSha256}`,
    );
  }

  return {
    mappingSha256,
    mappingEntries: mapping.entries.length,
    derivedGraphSha256,
    derivedNodes: derived.graph.nodes.length,
    derivedEdges: derived.graph.edges.length,
    ruleHandling: {
      comparedAcrossOrganizations: [...ABSENCE_RULES],
      perOrganizationOnly: [...PER_ORGANIZATION_ONLY_RULES],
    },
    discrepancyCounts: Object.fromEntries(
      ['AbsenceDifference', 'QuantityDifference', 'UnmappedPart'].map((kind) => [
        kind,
        derived.discrepancies.filter((item) => item.kind === kind).length,
      ]),
    ),
    discrepancies: derived.discrepancies,
    organizations: [
      { id: asIs.id, dataset: asIs.dataset, parts: asIs.parts.size, graphSha256: asIs.digests.graph },
      { id: toBe.id, dataset: toBe.dataset, parts: toBe.parts.size, graphSha256: toBe.digests.graph },
    ],
  };
}
