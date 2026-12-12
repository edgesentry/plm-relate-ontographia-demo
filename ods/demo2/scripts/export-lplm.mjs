#!/usr/bin/env node
// Write the committed Lean PLM export for organization A and refresh the
// digests in the organization catalog.
//
//   node ods/demo2/scripts/export-lplm.mjs [--check]
//
// --check rebuilds in memory and exits 1 if the committed export or catalog
// differ, without writing.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalize } from '../../../src/farmbot/agent/canonical.mjs';
import { buildExport } from '../lib/lplm-export.mjs';
import { ORG_CATALOG_PATH, REPO_ROOT, sha256 } from '../lib/run.mjs';

export const ORG_A = Object.freeze({
  dataset: 'org-a-farmbot',
  organization: { id: 'org-a', name: 'Organization A (simulated from the public FarmBot Genesis v1.7 documents)' },
  graph: 'farmbot/dist/farmbot.seed.json',
  partSources: 'farmbot/dist/farmbot.part-sources.json',
  lplmDefinitions: 'ods/demo2/vendor/lplm/lplm-defs.json',
  export: 'ods/demo2/datasets/org-a/farmbot.lplm.json',
});

/** @param {string} path */
function readRepo(path) {
  return readFileSync(join(REPO_ROOT, path));
}

function genesisPin() {
  const text = readFileSync(join(REPO_ROOT, 'farmbot/PROVENANCE.md'), 'utf8');
  const match = /Pin: \`([0-9a-f]{40})\`/.exec(text);
  if (!match) throw new Error('farmbot/PROVENANCE.md names no Genesis pin');
  return match[1];
}

export function buildOrgAExport() {
  const graph = readRepo(ORG_A.graph);
  const partSources = readRepo(ORG_A.partSources);
  const definitions = readRepo(ORG_A.lplmDefinitions);
  const envelope = buildExport({
    seed: JSON.parse(graph.toString('utf8')),
    partSources: JSON.parse(partSources.toString('utf8')),
    dataset: ORG_A.dataset,
    organization: ORG_A.organization,
    source: {
      graph: { path: ORG_A.graph, sha256: sha256(graph) },
      partSources: { path: ORG_A.partSources, sha256: sha256(partSources) },
    },
    lplmDefinitions: { path: ORG_A.lplmDefinitions, sha256: sha256(definitions) },
    upstreamCommit: genesisPin(),
  });
  // Compact, key-sorted JSON on one line keeps the committed file small and
  // byte-stable.
  const text = `${JSON.stringify(canonicalize(envelope))}\n`;
  const catalog = JSON.parse(readFileSync(ORG_CATALOG_PATH, 'utf8'));
  const entry = catalog.datasets.find((item) => item.id === ORG_A.dataset);
  if (!entry) throw new Error('the organization catalog has no ' + ORG_A.dataset + ' entry');
  entry.distributions = {
    export: { path: ORG_A.export, sha256: sha256(text) },
    graph: { path: ORG_A.graph, sha256: sha256(graph) },
    partSources: { path: ORG_A.partSources, sha256: sha256(partSources) },
  };
  return { text, catalogText: `${JSON.stringify(catalog, null, 2)}\n` };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { text, catalogText } = buildOrgAExport();
  if (process.argv.includes('--check')) {
    const same = readFileSync(join(REPO_ROOT, ORG_A.export), 'utf8') === text
      && readFileSync(ORG_CATALOG_PATH, 'utf8') === catalogText;
    if (!same) {
      console.error('the committed export or catalog is stale; run node ods/demo2/scripts/export-lplm.mjs');
      process.exit(1);
    }
    console.log('export and catalog are up to date');
  } else {
    writeFileSync(join(REPO_ROOT, ORG_A.export), text);
    writeFileSync(ORG_CATALOG_PATH, catalogText);
    console.log(`wrote ${ORG_A.export} and ${ORG_CATALOG_PATH}`);
  }
}
