// ODS Demo 2, Stage 2: two organizations and an explicit part-ID mapping ->
// derived cross-organization graph -> cross-organization discrepancies.
//
// Pipeline: recorded catalog -> resolve the comparison entry -> retrieve
// organization A, organization B (graph, part page paths, Lean PLM export,
// each checked against the catalog SHA-256 and validated like Stage 1) and
// the mapping table (SHA-256 checked, then parsed fail-closed) -> run the
// FarmBot checks and one parts query per organization on that organization's
// own Relate graph -> build the derived graph (application layer only) ->
// check its SHA-256 against the catalog pin.
//
// The Stage 1 path (run.mjs, the /farmbot/ seed and its findings) is not used
// or changed here beyond reusing its helpers.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { loadOntographia } from '@edgesentry/ontographia-wasm';
import initRelate, { RelateDb } from '@relate/relate-wasm';

import { canonicalJson } from '../../../src/farmbot/agent/canonical.mjs';
import { INTENT_FILES } from '../../../src/farmbot/agent/checks.mjs';
import { compileCheck } from '../../../src/farmbot/agent/compile.mjs';
import { collectFindings } from '../../../src/farmbot/agent/index.mjs';
import { nodeProperties } from '../../../src/farmbot/agent/values.mjs';
import { parseRelationshipEndpoints } from '../../../src/farmbot/ontology-relationships.mjs';
import { buildSeedStatements, loadSeed } from '../../../src/farmbot/seed-load.mjs';
import { ABSENCE_RULES, buildDerivedGraph, MappingError, parseMapping, PER_ORGANIZATION_ONLY_RULES } from './cross-org.mjs';
import {
  DigestError, InvalidExportError, loadOrgCatalog, REPO_ROOT, resolveDataset, sha256, UnresolvedError, validateExport,
} from './run.mjs';

const ONTOLOGY_PATH = join(REPO_ROOT, 'farmbot/ontology/farmbot.native.yaml');
const CHECKS_DIR = join(REPO_ROOT, 'farmbot/checks');
export const PARTS_INTENT = 'ods/demo2/intents/stage2-parts.json';
const ONTOGRAPHIA_WASM = join(REPO_ROOT, 'node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm');
const RELATE_WASM = join(REPO_ROOT, 'node_modules/@relate/relate-wasm/relate_bg.wasm');

/** Exit codes of the Stage 2 CLI. */
export const EXIT = Object.freeze({ ok: 0, error: 1, unresolved: 2, mapping: 3 });

/** @param {unknown} error */
export function exitCodeFor(error) {
  if (error instanceof UnresolvedError) return EXIT.unresolved;
  if (error instanceof MappingError) return EXIT.mapping;
  return EXIT.error;
}

/** @param {string} path */
const repoPath = (path) => (isAbsolute(path) ? path : join(REPO_ROOT, path));

/** Retrieve and validate one organization's dataset the way Stage 1 does. */
function loadOrganization(datasetId, catalogPath) {
  const { entry, files } = resolveDataset(datasetId, { catalogPath });
  const envelope = JSON.parse(files.export.bytes.toString('utf8'));
  const validation = validateExport(envelope);
  for (const kind of ['graph', 'partSources']) {
    if (envelope.source[kind].sha256 !== files[kind].sha256) {
      throw new DigestError('digest mismatch: the ' + datasetId + ' export was made from a different ' + kind + ' than the retrieved ' + files[kind].path);
    }
  }
  if (envelope.dataset !== entry.id || envelope.organization.id !== entry.organization.id) {
    throw new InvalidExportError('the export does not belong to this catalog entry', [
      'export ' + envelope.dataset + '/' + envelope.organization.id + ', catalog ' + entry.id + '/' + entry.organization.id,
    ]);
  }
  return {
    entry, files, validation,
    seed: JSON.parse(files.graph.bytes.toString('utf8')),
    partSources: JSON.parse(files.partSources.bytes.toString('utf8')),
  };
}

let relateReady = null;

/**
 * Run Stage 2 for one comparison entry of the catalog.
 *
 * @param {{ comparisonId: string, catalogPath?: string, checkDerivedPin?: boolean }} options
 *   checkDerivedPin defaults to true; only the data build script turns it off
 *   to compute the pin.
 */
export async function runStage2(options) {
  const catalog = loadOrgCatalog(options.catalogPath);
  const matches = (catalog.comparisons ?? []).filter((item) => item.id === options.comparisonId);
  if (matches.length !== 1) {
    throw new UnresolvedError('unresolved: ' + options.comparisonId + ': '
      + (matches.length === 0 ? 'no such comparison in the organization catalog' : 'the catalog lists it ' + matches.length + ' times'));
  }
  const [comparison] = matches;
  const ref = comparison.mapping;
  if (!ref || typeof ref.path !== 'string' || !/^[0-9a-f]{64}$/.test(ref.sha256 ?? '')) {
    throw new UnresolvedError('unresolved: ' + comparison.id + ': the catalog entry has no usable mapping distribution');
  }
  const checkPin = options.checkDerivedPin !== false;
  if (checkPin && !/^[0-9a-f]{64}$/.test(comparison.derivedGraph?.sha256 ?? '')) {
    throw new UnresolvedError('unresolved: ' + comparison.id + ': the catalog entry pins no derived graph digest');
  }
  const asIsData = loadOrganization(comparison.asIs, options.catalogPath);
  const toBeData = loadOrganization(comparison.toBe, options.catalogPath);
  if (!existsSync(repoPath(ref.path))) {
    throw new UnresolvedError('unresolved: ' + comparison.id + ': mapping file ' + ref.path + ' does not exist');
  }
  const mappingBytes = readFileSync(repoPath(ref.path));
  const mappingSha = sha256(mappingBytes);
  if (mappingSha !== ref.sha256) {
    throw new DigestError('digest mismatch: ' + ref.path + ' is sha256 ' + mappingSha + ', the catalog records ' + ref.sha256);
  }
  const mapping = parseMapping(mappingBytes.toString('utf8'));
  for (const [side, data] of [['asIs', asIsData], ['toBe', toBeData]]) {
    if (mapping[side].dataset !== data.entry.id || mapping[side].organization !== data.entry.organization.id) {
      throw new MappingError('the mapping table ' + side + ' side names ' + mapping[side].dataset + '/' + mapping[side].organization
        + ', the comparison uses ' + data.entry.id + '/' + data.entry.organization.id);
    }
  }

  const ontology = readFileSync(ONTOLOGY_PATH, 'utf8');
  const checks = Object.fromEntries(INTENT_FILES.map((file) => [file, JSON.parse(readFileSync(join(CHECKS_DIR, file), 'utf8'))]));
  const engine = await loadOntographia(readFileSync(ONTOGRAPHIA_WASM));
  relateReady ??= initRelate({ module_or_path: readFileSync(RELATE_WASM) });
  await relateReady;
  const partsCompiled = compileCheck(engine, ontology, JSON.parse(readFileSync(join(REPO_ROOT, PARTS_INTENT), 'utf8')));
  const partsQuery = { intent: PARTS_INTENT, cypher: partsCompiled.query, params: partsCompiled.params };

  const organizations = [asIsData, toBeData].map((data) => {
    const db = new RelateDb();
    loadSeed(db, buildSeedStatements(data.seed, parseRelationshipEndpoints(ontology)));
    const execute = (query, params) => {
      const result = JSON.parse(db.execute(query, JSON.stringify(params)));
      if (result.error) throw new Error(result.error);
      return result.rows ?? [];
    };
    const findings = collectFindings({
      engine, ontology, checks, execute,
      seed: { bytes: data.files.graph.bytes.length, digest: 'farmbot-graph-v1 sha256:' + data.files.graph.sha256 },
      sources: data.partSources.sources,
    });
    const rows = execute(partsQuery.cypher, partsQuery.params);
    const parts = new Map();
    for (const row of rows) {
      const properties = nodeProperties(row.part);
      if (typeof properties.id !== 'string' || parts.has(properties.id)) {
        throw new Error(data.entry.id + ': the parts query returned a missing or repeated part id ' + String(properties.id));
      }
      parts.set(properties.id, {
        name: String(properties.name), quantity_standard: properties.quantity_standard ?? null, quantity_xl: properties.quantity_xl ?? null,
      });
    }
    const ruleQueries = {};
    for (const rule of findings.rules) {
      ruleQueries[rule.id] = rule.intents.map((file) => {
        const compiled = compileCheck(engine, ontology, checks[file]);
        return { intent: 'farmbot/checks/' + file, cypher: compiled.query, params: compiled.params };
      });
    }
    return {
      id: data.entry.organization.id, dataset: data.entry.id,
      digests: {
        graph: data.files.graph.sha256, partSources: data.files.partSources.sha256, export: data.files.export.sha256,
        findings: sha256(canonicalJson(findings)),
      },
      parts, sources: data.partSources.sources, partsQuery, ruleQueries, findings, data,
    };
  });
  const [asIs, toBe] = organizations;
  const derived = buildDerivedGraph({ mapping: { path: ref.path, sha256: mappingSha, entries: mapping.entries }, asIs, toBe });
  if (checkPin && derived.sha256 !== comparison.derivedGraph.sha256) {
    throw new DigestError('digest mismatch: the derived graph is sha256 ' + derived.sha256 + ', the catalog pins ' + comparison.derivedGraph.sha256);
  }
  return {
    comparison: comparison.id,
    title: comparison.title,
    organizations: organizations.map((org) => ({
      organization: org.data.entry.organization, dataset: org.dataset,
      graph: { path: org.data.files.graph.path, sha256: org.digests.graph },
      partSources: { path: org.data.files.partSources.path, sha256: org.digests.partSources },
      export: { path: org.data.files.export.path, sha256: org.digests.export, ...org.data.validation },
      parts: org.parts.size,
      findings: {
        sha256: org.digests.findings,
        ruleCounts: Object.fromEntries(org.findings.rules.map((rule) => [rule.id, rule.findingCount])),
      },
    })),
    mapping: { path: ref.path, sha256: mappingSha, entries: mapping.entries.length },
    ruleHandling: {
      comparedAcrossOrganizations: [...ABSENCE_RULES],
      perOrganizationOnly: [...PER_ORGANIZATION_ONLY_RULES],
      note: 'Absence rules run per organization and are compared through mapping entries; R6 name-based inference is never applied across organizations.',
    },
    derivedGraph: {
      sha256: derived.sha256, nodes: derived.graph.nodes.length, edges: derived.graph.edges.length,
      graph: derived.graph,
    },
    discrepancyCounts: Object.fromEntries(['AbsenceDifference', 'QuantityDifference', 'UnmappedPart']
      .map((kind) => [kind, derived.discrepancies.filter((item) => item.kind === kind).length])),
    discrepancies: derived.discrepancies,
    perOrganizationFindings: Object.fromEntries(organizations.map((org) => [org.id, org.findings])),
  };
}
