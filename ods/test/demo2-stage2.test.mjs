// ODS Demo 2, Stage 2 (Issue #155): two organizations and an explicit
// part-ID mapping -> derived cross-organization graph -> discrepancies with
// evidence and executed Cypher. Offline on committed fixtures.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { canonicalJson } from '../../src/farmbot/agent/canonical.mjs';
import { buildDerivedGraph, MappingError, parseMapping } from '../demo2/lib/cross-org.mjs';
import { deriveOrgB, SIMULATED_CHANGES } from '../demo2/lib/org-b.mjs';
import { DigestError, ORG_CATALOG_PATH, REPO_ROOT, sha256, UnresolvedError } from '../demo2/lib/run.mjs';
import { EXIT, exitCodeFor, runStage2 } from '../demo2/lib/stage2.mjs';
import { buildStage2Files, catalogTextWith, COMPARISON, ORG_B } from '../demo2/scripts/build-stage2-data.mjs';
import { ORG_A } from '../demo2/scripts/export-lplm.mjs';

const read = (path) => readFileSync(join(REPO_ROOT, path), 'utf8');
const CLI = join(REPO_ROOT, 'ods/demo2/scripts/ods-demo2-stage2.mjs');
const mappingText = read(COMPARISON.mapping);
const catalog = JSON.parse(readFileSync(ORG_CATALOG_PATH, 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));

const temporary = [];
after(() => temporary.forEach((directory) => rmSync(directory, { recursive: true, force: true })));

/** Write a catalog changed by edit(catalog, directory) plus files; returns its path. */
function catalogWith(edit, files = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ods-demo2-stage2-'));
  temporary.push(directory);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  const copy = clone(catalog);
  edit(copy, directory);
  const path = join(directory, 'catalog.json');
  writeFileSync(path, JSON.stringify(copy));
  return path;
}

/** A catalog serving mapping text with a correct digest. */
const catalogWithMapping = (text) => catalogWith((copy, directory) => {
  copy.comparisons[0].mapping = { path: join(directory, 'mapping.json'), sha256: sha256(text) };
}, { 'mapping.json': text });

const runCli = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

let result;
before(async () => {
  result = await runStage2({ comparisonId: COMPARISON.id });
});

test('committed organization B data, mapping table and catalog pins rebuild byte for byte', () => {
  const files = buildStage2Files();
  for (const [path, text] of Object.entries(files)) assert.equal(read(path), text, path + ' is stale');
  const pinned = catalog.comparisons[0].derivedGraph.sha256;
  assert.equal(readFileSync(ORG_CATALOG_PATH, 'utf8'), catalogTextWith(files, pinned));
  for (const path of Object.keys(files)) assert.ok(read(path).split('\n').length <= 1500, path);
});

test('the catalog publishes both organizations and the mapping table with pinned digests; Stage 1 entry is unchanged', () => {
  const ids = catalog.datasets.map((entry) => entry.id);
  assert.deepEqual(ids, ['org-a-farmbot', 'org-b-farmbot', 'org-unpublished']);
  const orgA = catalog.datasets[0];
  assert.equal(orgA.distributions.graph.path, 'farmbot/dist/farmbot.seed.json');
  assert.equal(orgA.distributions.graph.sha256, 'd747ee0c794fc01ea0a3baa578d8c57b64301d04907383e1b85f4eb2fbe0d71f');
  assert.equal(orgA.distributions.export.sha256, '409f5618cc5c534ea6bffc1d4d118c9d566de8937f2f67de655345d60109241a');
  assert.equal(sha256(readFileSync(join(REPO_ROOT, ORG_A.graph))), orgA.distributions.graph.sha256);
  const [comparison] = catalog.comparisons;
  assert.equal(comparison.asIs, ORG_A.dataset);
  assert.equal(comparison.toBe, ORG_B.dataset);
  assert.equal(comparison.mapping.sha256, sha256(mappingText));
  assert.match(comparison.derivedGraph.sha256, /^[0-9a-f]{64}$/);
  assert.match(catalog.datasets[1].organization.name, /simulated from the public FarmBot/);
});

test('organization B is derived without mutating organization A and carries every documented difference', () => {
  const seedText = read(ORG_A.graph);
  const sourcesText = read(ORG_A.partSources);
  const seedA = JSON.parse(seedText);
  const { seed } = deriveOrgB(seedA, JSON.parse(sourcesText));
  assert.equal(canonicalJson(seedA), canonicalJson(JSON.parse(seedText)));
  const ids = new Set(seed.nodes.map((node) => node.id));
  for (const rename of SIMULATED_CHANGES.renames) {
    assert.ok(ids.has(rename.id) && !ids.has(rename.part), rename.id);
  }
  for (const edge of seed.edges) assert.ok(ids.has(edge.from) && ids.has(edge.to), edge.from + ' -> ' + edge.to);
});

test('Stage 2 runs end to end: both organizations, mapping table, derived graph pin, discrepancies with evidence and Cypher', () => {
  assert.equal(result.organizations.length, 2);
  assert.equal(result.mapping.entries, 148);
  assert.equal(result.derivedGraph.sha256, catalog.comparisons[0].derivedGraph.sha256);
  assert.deepEqual(result.discrepancies.map((item) => item.id), [
    'X-ABS-R3-cross-slide-plate', 'X-ABS-R3-power-supply-cable', 'X-ABS-R3-seed-trough-holder-mount',
    'X-ABS-R4-pulley', 'X-ABS-R7-cross-slide-plate', 'X-ABS-R8-power-supply-cable',
    'X-QTY-bearing-standard', 'X-QTY-bearing-xl', 'X-QTY-encoder-cable-xl', 'X-QTY-seed-bin-standard',
    'X-UNMAPPED-org-a-supergland', 'X-UNMAPPED-org-b-supergland',
  ]);
  const lines = mappingText.split('\n');
  for (const item of result.discrepancies) {
    assert.ok(item.queries.length > 0 && item.queries.every((query) => query.cypher.startsWith('CYPHER 25')), item.id);
    assert.ok(item.evidence.every((row) => typeof row.sourceFile === 'string'), item.id);
    if (item.kind === 'UnmappedPart') continue;
    const entry = item.evidence.find((row) => row.role === 'mapping-entry');
    assert.ok(entry && Number.isInteger(entry.line), item.id);
    assert.equal(JSON.parse(lines[entry.line - 1].trim().replace(/,$/, '')).standard, entry.facts.standard);
    assert.ok(new Set(item.queries.map((query) => query.organization)).size === 2, item.id);
  }
});

test('per-organization namespaces keep identical source ids apart in the derived graph', () => {
  const nodes = result.derivedGraph.graph.nodes;
  assert.equal(new Set(nodes.map((node) => node.id)).size, nodes.length);
  const parts = nodes.filter((node) => node.labels.includes('OrganizationPart'));
  assert.equal(parts.length, 298);
  for (const org of ['org-a', 'org-b']) {
    assert.ok(nodes.some((node) => node.id === org + '::part:Supergland'));
    assert.ok(parts.filter((node) => node.properties.organization === org).every((node) => node.id === org + '::' + node.properties.sourceId));
  }
});

test('joins come only from mapping entries: renamed parts join, a same-name part without an entry stays unmapped', () => {
  const seedBin = result.discrepancies.find((item) => item.id === 'X-QTY-seed-bin-standard');
  assert.deepEqual(seedBin.evidence.filter((row) => row.role === 'part').map((row) => row.facts.name), ['Seed Bin', 'Seed Container']);
  const unmapped = result.discrepancies.filter((item) => item.kind === 'UnmappedPart');
  assert.deepEqual(unmapped.map((item) => item.facts.organization), ['org-a', 'org-b']);
  const edges = result.derivedGraph.graph.edges;
  assert.ok(!edges.some((edge) => edge.type.startsWith('MAPS_') && edge.to.endsWith('::part:Supergland')));
  const mapsAsIs = edges.filter((edge) => edge.type === 'MAPS_AS_IS').length;
  assert.equal(mapsAsIs, 148);
});

test('cross-organization comparison nodes are new nodes linked to their mapping entry; inputs keep their values', () => {
  const nodes = new Map(result.derivedGraph.graph.nodes.map((node) => [node.id, node]));
  const difference = nodes.get('quantitydifference:std:bearing#standard');
  assert.deepEqual(difference.labels, ['QuantityDifference', 'CrossOrganizationComparison']);
  assert.deepEqual(difference.properties, { asIsQuantity: 60, difference: 4, toBeQuantity: 64, variant: 'standard' });
  assert.ok(result.derivedGraph.graph.edges.some((edge) => edge.from === difference.id && edge.type === 'COMPARES_MAPPING' && edge.to === 'mapping:std:bearing'));
  assert.equal(nodes.get('org-a::part:Bearing').properties.quantity_standard, 60);
  assert.equal(nodes.get('org-b::part:Bearing').properties.quantity_standard, 64);
});

// Synthetic organizations for the pure derived-graph builder.
const QUERY = { intent: 'synthetic.json', cypher: 'CYPHER 25\nMATCH (part:Part)\nRETURN part AS part', params: {} };
const finding = (rule, part) => ({ rule, id: rule + '-' + part, evidence: [{ role: 'part', nodeId: part, sourceFile: 'page.md', line: 3, facts: {} }] });
const org = (id, parts, findings = []) => ({
  id, dataset: id + '-data', digests: { graph: id },
  parts: new Map(parts.map(([part, quantity]) => [part, { name: part.slice(5), quantity_standard: quantity, quantity_xl: quantity }])),
  sources: {}, partsQuery: QUERY,
  ruleQueries: Object.fromEntries(['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'].map((rule) => [rule, [QUERY]])),
  findings: { findings },
});
const mapping = (...entries) => ({ path: 'map.json', sha256: 'm', entries: entries.map(([asIs, toBe], index) => ({ asIs, toBe, standard: 'std:' + index, line: index + 5 })) });

test('absence rules R3/R4/R7/R8 are compared per organization through the mapping; R1/R2/R6 are not compared across organizations', () => {
  const rules = ['R1', 'R2', 'R3', 'R4', 'R6', 'R7', 'R8'];
  const a = org('org-a', [['part:X', 1]], rules.map((rule) => finding(rule, 'part:X')));
  const b = org('org-b', [['part:Y', 1]]);
  const before = canonicalJson({ a: [...a.parts], b: [...b.parts], f: a.findings });
  const derived = buildDerivedGraph({ mapping: mapping(['part:X', 'part:Y']), asIs: a, toBe: b });
  assert.deepEqual(derived.discrepancies.map((item) => item.rule), ['R3', 'R4', 'R7', 'R8']);
  assert.equal(canonicalJson({ a: [...a.parts], b: [...b.parts], f: a.findings }), before);
  const both = buildDerivedGraph({ mapping: mapping(['part:X', 'part:Y']), asIs: a, toBe: org('org-b', [['part:Y', 1]], rules.map((rule) => finding(rule, 'part:Y'))) });
  assert.deepEqual(both.discrepancies, []);
});

test('no R6 or name-based join across organizations: same-name parts without an entry are both unmapped', () => {
  const a = org('org-a', [['part:Same', 1]], [finding('R6', 'part:Same')]);
  const b = org('org-b', [['part:Same', 9]]);
  const derived = buildDerivedGraph({ mapping: mapping(), asIs: a, toBe: b });
  assert.deepEqual(derived.discrepancies.map((item) => item.id), ['X-UNMAPPED-org-a-same', 'X-UNMAPPED-org-b-same']);
  assert.ok(!derived.graph.nodes.some((node) => node.labels.includes('CrossOrganizationComparison')));
});

test('a mapping entry naming a part an organization does not have is unresolved', () => {
  const a = org('org-a', [['part:X', 1]]);
  const b = org('org-b', [['part:Y', 1]]);
  assert.throws(() => buildDerivedGraph({ mapping: mapping(['part:X', 'part:Missing']), asIs: a, toBe: b }), UnresolvedError);
  assert.throws(() => buildDerivedGraph({ mapping: mapping(['part:Missing', 'part:Y']), asIs: a, toBe: b }), UnresolvedError);
});

const withEntries = (...lines) => mappingText.replace(/"entries": \[\n[\s\S]*\n  \]/, '"entries": [\n' + lines.join(',\n') + '\n  ]');
const entry = (asIs, standard, toBe) => '    ' + JSON.stringify({ asIs, standard, toBe });

test('conflicting, duplicate, ambiguous or malformed mapping tables fail closed', () => {
  assert.equal(parseMapping(withEntries(entry('part:A', 'std:a', 'part:A'))).entries[0].line, 7);
  const cases = {
    duplicate: [entry('part:A', 'std:a', 'part:A'), entry('part:A', 'std:a', 'part:A')],
    conflicting: [entry('part:A', 'std:a', 'part:A'), entry('part:A', 'std:b', 'part:B')],
    ambiguous: [entry('part:A', 'std:a', 'part:C'), entry('part:B', 'std:b', 'part:C')],
    standard: [entry('part:A', 'std:a', 'part:A'), entry('part:B', 'std:a', 'part:B')],
  };
  for (const [name, lines] of Object.entries(cases)) {
    assert.throws(() => parseMapping(withEntries(...lines)), MappingError, name);
  }
  assert.throws(() => parseMapping(withEntries('    {"asIs":"part:A","standard":"std:a"}')), MappingError);
  assert.throws(() => parseMapping(withEntries('    ' + JSON.stringify({ asIs: 'part:A', standard: 'std:s', toBe: 'part:A' }) + ', ' + JSON.stringify({ asIs: 'part:B', standard: 'std:t', toBe: 'part:B' }))), MappingError);
  assert.throws(() => parseMapping('{'), MappingError);
  for (const standard of ['std:a#xl', 'std:a::b', 'part:A']) {
    assert.throws(() => parseMapping(withEntries(entry('part:A', standard, 'part:A'))), MappingError, standard);
  }
  assert.equal(exitCodeFor(new MappingError('x')), EXIT.mapping);
  assert.equal(exitCodeFor(new UnresolvedError('x')), EXIT.unresolved);
  assert.equal(exitCodeFor(new DigestError('x')), EXIT.error);
});

test('the CLI exits 3 on a conflicting mapping table and 2 on unresolved entries', () => {
  const conflicting = runCli('--comparison', COMPARISON.id, '--catalog', catalogWithMapping(withEntries(
    entry('part:Bearing', 'std:a', 'part:Bearing'), entry('part:Bearing', 'std:b', 'part:Belt'),
  )));
  assert.equal(conflicting.status, 3, conflicting.stderr);
  assert.match(conflicting.stderr, /conflicting entries for AS-IS part:Bearing/);
  const unknownPart = runCli('--comparison', COMPARISON.id, '--catalog', catalogWithMapping(withEntries(entry('part:Bearing', 'std:a', 'part:Not There'))));
  assert.equal(unknownPart.status, 2, unknownPart.stderr);
  const missing = runCli('--comparison', COMPARISON.id, '--catalog', catalogWith((copy) => { copy.comparisons[0].mapping.path = 'ods/demo2/mappings/missing.json'; }));
  assert.equal(missing.status, 2, missing.stderr);
  const unknown = runCli('--comparison', 'org-a-vs-nobody');
  assert.equal(unknown.status, 2);
  const unpublished = runCli('--comparison', COMPARISON.id, '--catalog', catalogWith((copy) => { copy.comparisons[0].toBe = 'org-unpublished'; }));
  assert.equal(unpublished.status, 2, unpublished.stderr);
});

test('a digest mismatch on the mapping table, an organization input or the derived graph exits 1', async () => {
  const mappingDigest = runCli('--comparison', COMPARISON.id, '--catalog', catalogWith((copy) => { copy.comparisons[0].mapping.sha256 = '0'.repeat(64); }));
  assert.equal(mappingDigest.status, 1);
  assert.match(mappingDigest.stderr, /digest mismatch: ods\/demo2\/mappings/);
  const orgB = runCli('--comparison', COMPARISON.id, '--catalog', catalogWith((copy) => { copy.datasets[1].distributions.graph.sha256 = '0'.repeat(64); }));
  assert.equal(orgB.status, 1);
  assert.match(orgB.stderr, /digest mismatch: ods\/demo2\/datasets\/org-b\/farmbot.seed.json/);
  const derived = catalogWith((copy) => { copy.comparisons[0].derivedGraph.sha256 = '1'.repeat(64); });
  await assert.rejects(runStage2({ comparisonId: COMPARISON.id, catalogPath: derived }), /digest mismatch: the derived graph/);
});

test('the derived graph digest changes when one mapping entry changes and not otherwise', () => {
  const a = org('org-a', [['part:X', 1], ['part:Z', 2]]);
  const b = org('org-b', [['part:Y', 1], ['part:W', 3]]);
  const base = buildDerivedGraph({ mapping: mapping(['part:X', 'part:Y'], ['part:Z', 'part:W']), asIs: a, toBe: b });
  assert.equal(buildDerivedGraph({ mapping: mapping(['part:X', 'part:Y'], ['part:Z', 'part:W']), asIs: a, toBe: b }).sha256, base.sha256);
  const swapped = buildDerivedGraph({ mapping: mapping(['part:X', 'part:W'], ['part:Z', 'part:Y']), asIs: a, toBe: b });
  assert.notEqual(swapped.sha256, base.sha256);
});

test('a rule that reports the same part twice in one organization fails closed', () => {
  const a = org('org-a', [['part:X', 1]], [finding('R3', 'part:X'), { ...finding('R3', 'part:X'), id: 'R3-again' }]);
  assert.throws(() => buildDerivedGraph({ mapping: mapping(['part:X', 'part:Y']), asIs: a, toBe: org('org-b', [['part:Y', 1]]) }), /more than once/);
});

test('identical inputs give a byte-identical derived graph, digest, discrepancies and CLI output', async () => {
  const again = await runStage2({ comparisonId: COMPARISON.id });
  assert.equal(canonicalJson(again), canonicalJson(result));
  const first = runCli('--comparison', COMPARISON.id, '--json');
  const second = runCli('--comparison', COMPARISON.id, '--json');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, second.stdout);
  const output = JSON.parse(first.stdout);
  assert.equal(output.derivedGraph.sha256, catalog.comparisons[0].derivedGraph.sha256);
  assert.equal(output.derivedGraph.graph, undefined);
  assert.equal(output.perOrganizationFindings, undefined);
  assert.equal(output.discrepancies.length, 12);
});
