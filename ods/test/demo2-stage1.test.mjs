// ODS Demo 2, Stage 1 (Issue #150): organization catalog -> one organization's
// graph and Lean PLM export -> document mismatch findings with evidence and
// executed Cypher. Offline on committed fixtures; the run-time upstream schema
// check is tested against a local server serving a small synthetic schema.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { canonicalJson } from '../../src/farmbot/agent/canonical.mjs';
import { buildOrgAExport, ORG_A } from '../demo2/scripts/export-lplm.mjs';
import { schemaErrors } from '../demo2/lib/schema-check.mjs';
import { fetchUpstreamSchema, pinnedSchemaUrl, UPSTREAM_PIN, UpstreamError } from '../demo2/lib/upstream.mjs';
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

test('the upstream schema is pinned, not vendored', () => {
  assert.match(UPSTREAM_PIN.commit, /^[0-9a-f]{40}$/);
  assert.match(UPSTREAM_PIN.sha256, /^[0-9a-f]{64}$/);
  assert.equal(pinnedSchemaUrl(), `https://raw.githubusercontent.com/ivi-lplm/doc/${UPSTREAM_PIN.commit}/lplm-schema.json`);
  assert.deepEqual(envelope.lplm.pin, { commit: UPSTREAM_PIN.commit, sha256: UPSTREAM_PIN.sha256 });
  const tracked = spawnSync('git', ['ls-files'], { encoding: 'utf8', cwd: REPO_ROOT }).stdout.split('\n');
  assert.deepEqual(tracked.filter((path) => /lplm-(schema|defs)\.json$|(^|\/)vendor\/lplm\//.test(path)), []);
});

test('the committed export is the deterministic output of the exporter, and the catalog digests match', () => {
  const first = buildOrgAExport();
  const second = buildOrgAExport();
  assert.equal(first.text, second.text);
  assert.equal(first.text, exportText, 'the committed export is stale');
  assert.equal(first.catalogText, readFileSync(ORG_CATALOG_PATH, 'utf8'), 'the catalog digests are stale');
});

test('the committed export passes the demo schema, references and evidence checks', () => {
  assert.deepEqual(schemaErrors(exchangeSchema, envelope), []);
  const result = validateExport(envelope);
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

test('invalid entity payloads fail the demo entity profile', () => {
  const missingChild = clone(envelope);
  delete missingChild.entities.ItemConfiguration[0].child_item_id;
  assert.throws(() => validateExport(missingChild),
    (error) => error instanceof InvalidExportError && /missing required property child_item_id/.test(error.message));
  const textQuantity = clone(envelope);
  textQuantity.entities.ItemConfiguration[0].quantity = 'four';
  assert.throws(() => validateExport(textQuantity), /expected number, got string/);
  const extraField = clone(envelope);
  extraField.entities.ProductionItem[0].status = 'retired';
  assert.throws(() => validateExport(extraField), /\.status/);
});

test('an invalid envelope or evidence sidecar fails the demo schema', () => {
  const extra = clone(envelope);
  extra.unexpected = true;
  assert.throws(() => validateExport(extra), /demo exchange schema/);
  const noFile = clone(envelope);
  delete noFile.evidence[0].sourceFile;
  assert.throws(() => validateExport(noFile), /missing required property sourceFile/);
  const badLine = clone(envelope);
  badLine.evidence[0].line = 0;
  assert.throws(() => validateExport(badLine), /below minimum/);
});

test('dangling references and entities without evidence are rejected', () => {
  const dangling = clone(envelope);
  dangling.entities.ItemConfiguration[0].child_item_id = 'part:Does Not Exist';
  assert.throws(() => validateExport(dangling), /is not an exported ProductionItem/);
  const uncovered = clone(envelope);
  uncovered.evidence = uncovered.evidence.filter((row) => row.entity !== 'ProductionProcess');
  assert.throws(() => validateExport(uncovered), /has no evidence entry/);
  const duplicated = clone(envelope);
  duplicated.evidence.push(clone(duplicated.evidence[0]));
  assert.throws(() => validateExport(duplicated), /listed more than once/);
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

// A synthetic stand-in for the upstream schema, written for these tests.
const SYNTHETIC = {
  $defs: {
    ProductionItem: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
    ItemGroup: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
    ItemConfiguration: {
      type: 'object', required: ['id', 'parent_item_id', 'child_item_id'],
      properties: { quantity: { type: 'number' } },
    },
    ItemDocument: { type: 'object', required: ['id', 'production_item_id'] },
    ProductionProcess: { type: 'object', required: ['id'] },
  },
};
const synthetic = (edit = () => {}) => {
  const schema = clone(SYNTHETIC);
  edit(schema);
  return JSON.stringify(schema);
};

/** Serve `routes` (path -> [status, body]) on a free local port. */
async function serve(routes) {
  const server = createServer((request, response) => {
    const [status, body] = routes[request.url] ?? [404, 'not found'];
    response.writeHead(status).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

const upstreamOptions = (base, body, path = '/schema.json') => ({
  url: base + path, sha256: sha256(body),
});

test('run-time upstream check: matching digest and valid entities pass', async () => {
  const body = synthetic();
  const base = await serve({ '/schema.json': [200, body] });
  const fetched = await fetchUpstreamSchema(upstreamOptions(base, body));
  assert.equal(fetched.sha256, sha256(body));
  const result = await runStage1({ datasetId: ORG_A.dataset, verifyUpstream: upstreamOptions(base, body) });
  assert.deepEqual(result.export.upstreamSchema,
    { commit: UPSTREAM_PIN.commit, sha256: sha256(body), url: base + '/schema.json' });
  assert.equal(result.findings.findings.length, JSON.parse(read('farmbot/dist/farmbot.findings.json')).findings.length);
  const offline = await runStage1({ datasetId: ORG_A.dataset });
  assert.equal(offline.export.upstreamSchema, null);
});

test('run-time upstream check fails closed on a digest mismatch', async () => {
  const body = synthetic();
  const base = await serve({ '/schema.json': [200, body] });
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, verifyUpstream: { url: base + '/schema.json', sha256: 'c'.repeat(64) } }),
    (error) => error instanceof UpstreamError && /digest mismatch/.test(error.message));
  await assert.rejects(fetchUpstreamSchema({ url: base + '/schema.json' }),
    (error) => error instanceof UpstreamError && /digest mismatch/.test(error.message));
});

test('run-time upstream check fails closed on a non-200 status, a dead server and a bad URL', async () => {
  const body = synthetic();
  const base = await serve({ '/schema.json': [200, body], '/gone.json': [500, body] });
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, verifyUpstream: upstreamOptions(base, body, '/gone.json') }),
    (error) => error instanceof UpstreamError && /HTTP 500/.test(error.message));
  await assert.rejects(fetchUpstreamSchema(upstreamOptions(base, body, '/missing.json')), /HTTP 404/);
  await assert.rejects(fetchUpstreamSchema({ url: 'http://127.0.0.1:9/schema.json', sha256: sha256(body) }),
    (error) => error instanceof UpstreamError && /fetch failed/.test(error.message));
  await assert.rejects(fetchUpstreamSchema({ url: 'file:///etc/hostname', sha256: sha256(body) }), /must be http/);
  const notJson = 'not json';
  const other = await serve({ '/x': [200, notJson], '/y': [200, '{}'] });
  await assert.rejects(fetchUpstreamSchema(upstreamOptions(other, notJson, '/x')), /not valid JSON/);
  await assert.rejects(fetchUpstreamSchema(upstreamOptions(other, '{}', '/y')), /no \$defs object/);
  for (const text of ['{"$defs":null}', '{"$defs":[]}']) {
    const bad = await serve({ '/z': [200, text] });
    await assert.rejects(fetchUpstreamSchema(upstreamOptions(bad, text, '/z')), /no \$defs object/);
  }
  const huge = 'x'.repeat(5 * 1024 * 1024 + 1);
  const big = await serve({ '/big': [200, huge] });
  await assert.rejects(fetchUpstreamSchema(upstreamOptions(big, huge, '/big')), /larger than/);
  for (const pin of [{ ...UPSTREAM_PIN, commit: '../main' }, { ...UPSTREAM_PIN, path: '../x.json' },
    { ...UPSTREAM_PIN, repository: 'https://example.org/a/b' }]) {
    assert.throws(() => pinnedSchemaUrl(pin), UpstreamError);
  }
});

test('run-time upstream check fails closed when an entity violates the fetched definitions', async () => {
  const body = synthetic((schema) => { schema.$defs.ProductionItem.required.push('serial_number'); });
  const base = await serve({ '/schema.json': [200, body] });
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, verifyUpstream: upstreamOptions(base, body) }),
    (error) => error instanceof InvalidExportError
      && /upstream lplm-schema.json/.test(error.message) && /missing required property serial_number/.test(error.message));
  const missing = synthetic((schema) => { delete schema.$defs.ItemGroup; });
  const base2 = await serve({ '/schema.json': [200, missing] });
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, verifyUpstream: upstreamOptions(base2, missing) }),
    /unresolvable \$ref/);
  const unsupported = synthetic((schema) => { schema.$defs.ProductionItem.oneOf = []; });
  const base3 = await serve({ '/schema.json': [200, unsupported] });
  await assert.rejects(runStage1({ datasetId: ORG_A.dataset, verifyUpstream: upstreamOptions(base3, unsupported) }),
    /unsupported JSON Schema keyword oneOf/);
});

test('run-time upstream check refuses an export that names another pin', async () => {
  const body = synthetic();
  const base = await serve({ '/schema.json': [200, body] });
  const other = clone(envelope);
  other.lplm.pin.sha256 = 'b'.repeat(64);
  await assert.rejects(runStage1({
    datasetId: ORG_A.dataset, catalogPath: catalogWithExport(canonicalJson(other)),
    verifyUpstream: upstreamOptions(base, body),
  }), (error) => error instanceof DigestError && /different upstream schema pin/.test(error.message));
});

test('the CLI --verify-upstream-schema exits 1 on a digest mismatch or a failed fetch', async () => {
  const body = synthetic();
  const base = await serve({ '/schema.json': [200, body] });
  const cli = (...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, '--dataset', ORG_A.dataset, ...args], { cwd: REPO_ROOT });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stderr }));
  });
  // The CLI always compares against the pin, so a synthetic schema cannot pass.
  const mismatch = await cli('--verify-upstream-schema', '--upstream-schema-url', base + '/schema.json');
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /digest mismatch/);
  const missing = await cli('--verify-upstream-schema', '--upstream-schema-url', base + '/nope');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /HTTP 404/);
  const orphan = await cli('--upstream-schema-url', base + '/schema.json');
  assert.equal(orphan.status, 1);
  assert.match(orphan.stderr, /needs --verify-upstream-schema/);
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
