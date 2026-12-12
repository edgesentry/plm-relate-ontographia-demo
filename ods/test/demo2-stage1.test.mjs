// ODS Demo 2, Stage 1 (Issue #150): organization catalog -> one organization's
// graph and Lean PLM export -> document mismatch findings with evidence and
// executed Cypher. Offline, on committed fixtures only.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { canonicalJson } from '../../src/farmbot/agent/canonical.mjs';
import { buildOrgAExport, ORG_A } from '../demo2/scripts/export-lplm.mjs';
import { schemaErrors } from '../demo2/lib/schema-check.mjs';
import {
  DigestError,
  EXCHANGE_SCHEMA_PATH,
  InvalidExportError,
  ORG_CATALOG_PATH,
  REPO_ROOT,
  resolveDataset,
  runStage1,
  sha256,
  UnresolvedError,
  validateExport,
} from '../demo2/lib/run.mjs';

const read = (path) => readFileSync(join(REPO_ROOT, path), 'utf8');
const exportText = read(ORG_A.export);
const envelope = JSON.parse(exportText);
const definitions = JSON.parse(read(ORG_A.lplmDefinitions));
const exchangeSchema = JSON.parse(readFileSync(EXCHANGE_SCHEMA_PATH, 'utf8'));
const seed = JSON.parse(read(ORG_A.graph));
const CLI = join(REPO_ROOT, 'ods/demo2/scripts/ods-demo2.mjs');

const temporary = [];
after(() => temporary.forEach((directory) => rmSync(directory, { recursive: true, force: true })));

/** Write a catalog whose org-a entry is changed by `edit`; returns its path. */
function catalogWith(edit, files = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ods-demo2-'));
  temporary.push(directory);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  const catalog = JSON.parse(readFileSync(ORG_CATALOG_PATH, 'utf8'));
  edit(catalog.datasets.find((entry) => entry.id === ORG_A.dataset), directory);
  const path = join(directory, 'catalog.json');
  writeFileSync(path, JSON.stringify(catalog));
  return path;
}

/** A catalog that serves `text` as org-a's export, with a correct digest. */
function catalogWithExport(text) {
  return catalogWith((entry, directory) => {
    entry.distributions.export = { path: join(directory, 'export.json'), sha256: sha256(text) };
  }, { 'export.json': text });
}

const clone = (value) => JSON.parse(JSON.stringify(value));

test('the schema checker reports type, required, enum, additionalProperties and format errors', () => {
  const schema = {
    type: 'object', required: ['a'], additionalProperties: false,
    properties: { a: { type: 'integer' }, b: { enum: ['x'] }, c: { type: 'string', format: 'uri' } },
  };
  assert.deepEqual(schemaErrors(schema, { a: 1, b: 'x', c: 'https://example.org/a' }), []);
  const errors = schemaErrors(schema, { a: 1.5, b: 'y', c: 'not a uri', d: 1 });
  assert.equal(errors.length, 4, errors.join('\n'));
  assert.deepEqual(schemaErrors(schema, {}), ['$: missing required property a']);
});

test('the schema checker throws on a keyword it does not implement', () => {
  assert.throws(() => schemaErrors({ oneOf: [] }, 1), /unsupported JSON Schema keyword oneOf/);
  assert.throws(() => schemaErrors({ $ref: '#/$defs/Missing' }, 1), /unresolvable/);
  // A keyword in a branch the value never reaches still fails closed.
  assert.throws(() => schemaErrors({ type: 'string', properties: { a: { oneOf: [] } } }, 1),
    /unsupported JSON Schema keyword oneOf/);
  assert.throws(() => schemaErrors({ format: 'email' }, 1), /unsupported format email/);
});

test('the vendored Lean PLM definitions keep the pinned BOM/BOP entities', () => {
  for (const name of ['BaseEntity', 'ProductionItem', 'ItemGroup', 'ItemConfiguration',
    'ItemDocument', 'ProductionProcess', 'ProductionStep']) {
    assert.ok(definitions.$defs[name], `missing $defs.${name}`);
  }
  assert.deepEqual(definitions.$defs.ItemConfiguration.required, ['id', 'parent_item_id', 'child_item_id']);
  assert.equal(envelope.lplm.definitions.sha256, sha256(read(ORG_A.lplmDefinitions)));
});

test('the committed export is the deterministic output of the exporter, and the catalog digests match', () => {
  const first = buildOrgAExport();
  const second = buildOrgAExport();
  assert.equal(first.text, second.text);
  assert.equal(first.text, exportText, 'the committed export is stale');
  assert.equal(first.catalogText, readFileSync(ORG_CATALOG_PATH, 'utf8'), 'the catalog digests are stale');
});

test('the committed export passes the demo schema and the lplm-schema.json definitions', () => {
  assert.deepEqual(schemaErrors(exchangeSchema, envelope), []);
  const result = validateExport(envelope, { lplmDefinitions: definitions });
  assert.ok(result.entityCounts.ProductionItem > 0);
  assert.ok(result.entityCounts.ItemConfiguration > 0);
  assert.deepEqual(envelope.notExported.map((item) => item.entity), ['ProductionStep']);
});

test('the export maps every part and every constructed grouping, and no ProductionStep is invented', () => {
  const items = new Map(envelope.entities.ProductionItem.map((item) => [item.id, item]));
  const parts = seed.nodes.filter((node) => node.labels.includes('Part'));
  for (const part of parts) assert.equal(items.get(part.id)?.classification, 'part', part.id);
  for (const node of seed.nodes) {
    if (node.labels.includes('AssemblyChapter')) {
      assert.equal(items.get(node.id)?.classification, 'constructed-ebom:AssemblyChapter');
    }
    if (node.labels.includes('Kit')) assert.equal(items.get(node.id)?.classification, 'constructed-mbom:Kit');
  }
  assert.equal('ProductionStep' in envelope.entities, false);
  for (const process of envelope.entities.ProductionProcess) {
    assert.equal(process.classification, 'document-structure-container');
  }
});

test('ItemConfiguration evidence carries the usage line and the upstream file URI', () => {
  const nodes = new Map(seed.nodes.map((node) => [node.id, node]));
  const evidence = envelope.evidence.filter((row) => row.entity === 'ItemConfiguration');
  assert.equal(evidence.length, envelope.entities.ItemConfiguration.length);
  let withLine = 0;
  for (const row of evidence) {
    const usage = nodes.get(row.nodeId);
    assert.ok(usage?.labels.includes('Usage'), row.nodeId);
    assert.equal(row.line, usage.properties.line_number ?? null);
    if (row.line !== null) {
      withLine += 1;
      assert.ok(row.evidenceUri.endsWith(`#L${row.line}`), row.evidenceUri);
    }
    assert.ok(row.evidenceUri.includes(envelope.source.upstream.commit));
  }
  assert.ok(withLine > 0, 'no configuration has a source line');
  const changed = envelope.evidence.filter((row) => row.history.length > 0);
  assert.ok(changed.length > 0, 'no part carries change history');
});

test('invalid entity payloads fail the lplm-schema.json definitions', () => {
  const missingChild = clone(envelope);
  delete missingChild.entities.ItemConfiguration[0].child_item_id;
  assert.throws(() => validateExport(missingChild, { lplmDefinitions: definitions }),
    (error) => error instanceof InvalidExportError && /missing required property child_item_id/.test(error.message));
  const textQuantity = clone(envelope);
  textQuantity.entities.ItemConfiguration[0].quantity = 'four';
  assert.throws(() => validateExport(textQuantity, { lplmDefinitions: definitions }), /expected number, got string/);
  const badStatus = clone(envelope);
  badStatus.entities.ProductionItem[0].status = 'retired';
  assert.throws(() => validateExport(badStatus, { lplmDefinitions: definitions }), /is not one of/);
});

test('an invalid envelope or evidence sidecar fails the demo schema', () => {
  const extra = clone(envelope);
  extra.unexpected = true;
  assert.throws(() => validateExport(extra, { lplmDefinitions: definitions }), /demo exchange schema/);
  const noFile = clone(envelope);
  delete noFile.evidence[0].sourceFile;
  assert.throws(() => validateExport(noFile, { lplmDefinitions: definitions }), /missing required property sourceFile/);
  const badLine = clone(envelope);
  badLine.evidence[0].line = 0;
  assert.throws(() => validateExport(badLine, { lplmDefinitions: definitions }), /below minimum/);
});

test('dangling references and entities without evidence are rejected', () => {
  const dangling = clone(envelope);
  dangling.entities.ItemConfiguration[0].child_item_id = 'part:Does Not Exist';
  assert.throws(() => validateExport(dangling, { lplmDefinitions: definitions }), /is not an exported ProductionItem/);
  const uncovered = clone(envelope);
  uncovered.evidence = uncovered.evidence.filter((row) => row.entity !== 'ProductionProcess');
  assert.throws(() => validateExport(uncovered, { lplmDefinitions: definitions }), /has no evidence entry/);
  const duplicated = clone(envelope);
  duplicated.evidence.push(clone(duplicated.evidence[0]));
  assert.throws(() => validateExport(duplicated, { lplmDefinitions: definitions }), /listed more than once/);
});

test('catalog resolution retrieves one organization and reports unresolved entries', () => {
  const { entry, files } = resolveDataset(ORG_A.dataset);
  assert.equal(entry.organization.id, 'org-a');
  assert.equal(files.graph.sha256, sha256(read(ORG_A.graph)));
  assert.throws(() => resolveDataset('org-unpublished'),
    (error) => error instanceof UnresolvedError && /does not exist/.test(error.message));
  assert.throws(() => resolveDataset('no-such-dataset'),
    (error) => error instanceof UnresolvedError && /no such dataset/.test(error.message));
});

test('a catalog digest mismatch stops retrieval', () => {
  const catalogPath = catalogWith((entry) => { entry.distributions.graph.sha256 = 'f'.repeat(64); });
  assert.throws(() => resolveDataset(ORG_A.dataset, { catalogPath }),
    (error) => error instanceof DigestError && /farmbot.seed.json/.test(error.message));
});

test('Stage 1 findings equal the existing single-organization findings for the same data', async () => {
  const result = await runStage1({ datasetId: ORG_A.dataset });
  assert.equal(canonicalJson(result.findings), read('farmbot/dist/farmbot.findings.json'));
  assert.ok(result.findings.findings.length > 0);
  for (const finding of result.findings.findings) {
    assert.ok(finding.evidence.length > 0, finding.id);
    for (const evidence of finding.evidence) assert.equal(typeof evidence.sourceFile, 'string');
    assert.ok(finding.queries.length > 0, finding.id);
    for (const query of finding.queries) assert.match(query.cypher, /^CYPHER 25\n/);
  }
  assert.ok(result.findings.findings.some((finding) => finding.evidence.some((row) => row.line !== null)));
});

test('Stage 1 refuses an export made from a different graph', async () => {
  const other = clone(envelope);
  other.source.graph.sha256 = 'a'.repeat(64);
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, catalogPath: catalogWithExport(canonicalJson(other)) }),
    (error) => error instanceof DigestError && /different graph/.test(error.message));
});

test('Stage 1 refuses an invalid export before running any check', async () => {
  const invalid = clone(envelope);
  delete invalid.entities.ItemConfiguration[0].parent_item_id;
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, catalogPath: catalogWithExport(canonicalJson(invalid)) }),
    InvalidExportError);
});

test('Stage 1 reads Lean PLM definitions only from the pinned path', async () => {
  const elsewhere = clone(envelope);
  elsewhere.lplm.definitions.path = 'package.json';
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, catalogPath: catalogWithExport(canonicalJson(elsewhere)) }),
    (error) => error instanceof InvalidExportError && /must name ods\/demo2\/vendor\/lplm\/lplm-defs.json/.test(error.message));
});

test('the CLI exits 0 with JSON findings, 2 when unresolved and 1 on a digest mismatch', () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
  const ok = run('--dataset', ORG_A.dataset, '--json');
  assert.equal(ok.status, 0, ok.stderr);
  const result = JSON.parse(ok.stdout);
  assert.equal(result.organization.id, 'org-a');
  assert.equal(result.findings.findings.length, JSON.parse(read('farmbot/dist/farmbot.findings.json')).findings.length);
  const text = run('--dataset', ORG_A.dataset);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /does not decide which document is correct/);
  assert.match(text.stdout, /CYPHER 25/);
  const unresolved = run('--dataset', 'org-unpublished');
  assert.equal(unresolved.status, 2);
  assert.match(unresolved.stderr, /^unresolved: org-unpublished/);
  const catalogPath = catalogWith((entry) => { entry.distributions.export.sha256 = 'e'.repeat(64); });
  const mismatch = run('--dataset', ORG_A.dataset, '--catalog', catalogPath);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /digest mismatch/);
  assert.equal(run().status, 1);
});
