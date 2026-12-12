#!/usr/bin/env node
// Write the committed Stage 2 data: organization B (derived from organization
// A, see ods/demo2/lib/org-b.mjs), its Lean PLM export, the explicit part-ID
// mapping table, and their digests plus the derived graph digest in the
// organization catalog.
//
//   node ods/demo2/scripts/build-stage2-data.mjs [--check]
//
// --check rebuilds in memory and exits 1 if a committed file or the catalog
// pins differ, without writing.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalize } from '../../../src/farmbot/agent/canonical.mjs';
import { buildExport } from '../lib/lplm-export.mjs';
import { buildMappingText, deriveOrgB } from '../lib/org-b.mjs';
import { ORG_CATALOG_PATH, REPO_ROOT, sha256 } from '../lib/run.mjs';
import { runStage2 } from '../lib/stage2.mjs';
import { UPSTREAM_PIN } from '../lib/upstream.mjs';
import { ORG_A } from './export-lplm.mjs';

export const ORG_B = Object.freeze({
  dataset: 'org-b-farmbot',
  title: 'FarmBot Genesis v1.7 BOM and process documents, second organization copy (simulated)',
  organization: { id: 'org-b', name: 'Organization B (simulated from the public FarmBot Genesis v1.7 documents, with documented differences)' },
  graph: 'ods/demo2/datasets/org-b/farmbot.seed.json',
  partSources: 'ods/demo2/datasets/org-b/farmbot.part-sources.json',
  export: 'ods/demo2/datasets/org-b/farmbot.lplm.json',
});
export const COMPARISON = Object.freeze({
  id: 'org-a-vs-org-b',
  title: 'Cross-organization BOM/BOP comparison of organization A and organization B (simulated)',
  mapping: 'ods/demo2/mappings/org-a-to-org-b.parts.json',
});

const readRepo = (path) => readFileSync(join(REPO_ROOT, path));

function genesisPin() {
  const text = readFileSync(join(REPO_ROOT, 'farmbot/PROVENANCE.md'), 'utf8');
  const match = /Pin: \u0060([0-9a-f]{40})\u0060/.exec(text);
  if (!match) throw new Error('farmbot/PROVENANCE.md names no Genesis pin');
  return match[1];
}

/** Build every Stage 2 data file in memory. */
export function buildStage2Files() {
  const seedA = JSON.parse(readRepo(ORG_A.graph).toString('utf8'));
  const sourcesA = JSON.parse(readRepo(ORG_A.partSources).toString('utf8'));
  const { seed, partSources } = deriveOrgB(seedA, sourcesA);
  const graphText = JSON.stringify(canonicalize(seed)) + '\n';
  const sourcesText = JSON.stringify(canonicalize(partSources)) + '\n';
  const envelope = buildExport({
    seed, partSources, dataset: ORG_B.dataset, organization: ORG_B.organization,
    source: {
      graph: { path: ORG_B.graph, sha256: sha256(graphText) },
      partSources: { path: ORG_B.partSources, sha256: sha256(sourcesText) },
    },
    lplmPin: { commit: UPSTREAM_PIN.commit, sha256: UPSTREAM_PIN.sha256 },
    upstreamCommit: genesisPin(),
  });
  const exportText = JSON.stringify(canonicalize(envelope)) + '\n';
  const mappingText = buildMappingText(seedA);
  return {
    [ORG_B.graph]: graphText, [ORG_B.partSources]: sourcesText, [ORG_B.export]: exportText, [COMPARISON.mapping]: mappingText,
  };
}

/** Return the catalog text with organization B and the comparison entry. */
export function catalogTextWith(files, derivedSha) {
  const catalog = JSON.parse(readFileSync(ORG_CATALOG_PATH, 'utf8'));
  const entryB = {
    id: ORG_B.dataset, title: ORG_B.title, organization: ORG_B.organization,
    distributions: {
      export: { path: ORG_B.export, sha256: sha256(files[ORG_B.export]) },
      graph: { path: ORG_B.graph, sha256: sha256(files[ORG_B.graph]) },
      partSources: { path: ORG_B.partSources, sha256: sha256(files[ORG_B.partSources]) },
    },
  };
  const index = catalog.datasets.findIndex((entry) => entry.id === ORG_B.dataset);
  if (index >= 0) catalog.datasets[index] = entryB;
  else catalog.datasets.splice(catalog.datasets.findIndex((entry) => entry.id === ORG_A.dataset) + 1, 0, entryB);
  catalog.comparisons = [{
    id: COMPARISON.id, title: COMPARISON.title, asIs: ORG_A.dataset, toBe: ORG_B.dataset,
    mapping: { path: COMPARISON.mapping, sha256: sha256(files[COMPARISON.mapping]) },
    derivedGraph: { sha256: derivedSha },
  }];
  return JSON.stringify(catalog, null, 2) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const files = buildStage2Files();
  if (process.argv.includes('--check')) {
    const stale = Object.entries(files).filter(([path, text]) => readRepo(path).toString('utf8') !== text).map(([path]) => path);
    const current = JSON.parse(readFileSync(ORG_CATALOG_PATH, 'utf8'));
    const pinned = current.comparisons?.find((item) => item.id === COMPARISON.id)?.derivedGraph?.sha256 ?? '';
    if (readFileSync(ORG_CATALOG_PATH, 'utf8') !== catalogTextWith(files, pinned)) stale.push(ORG_CATALOG_PATH);
    if (stale.length) {
      console.error('stale: ' + stale.join(', ') + '; run node ods/demo2/scripts/build-stage2-data.mjs');
      process.exit(1);
    }
    await runStage2({ comparisonId: COMPARISON.id });
    console.log('Stage 2 data, catalog and derived graph pin are up to date');
  } else {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(REPO_ROOT, path)), { recursive: true });
      writeFileSync(join(REPO_ROOT, path), text);
    }
    writeFileSync(ORG_CATALOG_PATH, catalogTextWith(files, '0'.repeat(64)));
    const result = await runStage2({ comparisonId: COMPARISON.id, checkDerivedPin: false });
    writeFileSync(ORG_CATALOG_PATH, catalogTextWith(files, result.derivedGraph.sha256));
    console.log('wrote ' + Object.keys(files).join(', ') + ' and the catalog (derived graph sha256 ' + result.derivedGraph.sha256 + ')');
  }
}
