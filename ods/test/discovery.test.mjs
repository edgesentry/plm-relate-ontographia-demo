// Stage 2: the service is found through an ODS L4 Discovery Service and the
// Aspect Model is retrieved through the registered connection metadata. The
// tests run offline against a local mock of the verified Discovery Service
// HTTP contract (./mock-discovery.mjs) and the read-only fixture server, seed
// it with the real seed script, and require Stage 2 to return exactly the
// Stage 1 answer.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { loadAspectModelBytes } from '../lib/aspect.mjs';
import { buildDomainApplication, L4_DISCOVERY_COMMIT } from '../lib/discovery.mjs';
import { loadVendoredOntographia } from '../lib/engine.mjs';
import { runDemo } from '../lib/run.mjs';
import { createFixtureServer } from '../docker/serve-fixtures.mjs';
import { startMockDiscovery } from './mock-discovery.mjs';
import {
  LANDING_PORTS_INTENT,
  PORT_DISCOVERY_SERVICE_ID,
  ROOT,
  UASL_ASPECT_MODEL,
  UASL_SERVICE_ID,
  UNKNOWN_TERM_INTENT,
  UNRESOLVABLE_SERVICE_ID,
  sha256File,
} from './helpers.mjs';

const exec = promisify(execFile);
const CLI = join(ROOT, 'ods', 'scripts', 'ods-demo.mjs');
const SEED = join(ROOT, 'ods', 'docker', 'seed.mjs');
const UASL_URN = 'urn:samm:com.uasl.service:1.2.0#UaslService';
const UASL_DIR = 'sdk-for-semantics/UASL_AspectModel';

let discovery;
let fixtures;
let fixturesBase;

async function cli(args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [CLI, ...args], { cwd: ROOT });
    return { status: 0, stdout, stderr };
  } catch (error) {
    return { status: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

/** A UASL registration with selected fields replaced. */
function uaslApp(overrides = {}) {
  const file = (rel) => ({ url: `${fixturesBase}${rel}`, sha256: sha256File(join(ROOT, 'ods', 'fixtures', rel)) });
  return buildDomainApplication({
    serviceId: UASL_SERVICE_ID,
    title: 'UASL Unified Service (production)',
    instance: file(`${UASL_DIR}/UASL_Instance.ttl`),
    api: file(`${UASL_DIR}/UASL_API.ttl`),
    aspectModels: [{ urn: UASL_URN, ...file(`${UASL_DIR}/UASL_AspectModel.ttl`) }],
    ...overrides,
  });
}

before(async () => {
  discovery = await startMockDiscovery();
  fixtures = createFixtureServer();
  await new Promise((done) => fixtures.listen(0, '127.0.0.1', done));
  fixturesBase = `http://127.0.0.1:${fixtures.address().port}/fixtures/`;
  const seeded = await exec(process.execPath, [
    SEED, '--discovery-url', discovery.url, '--fixtures-base-url', fixturesBase, '--wait-seconds', '5',
  ], { cwd: ROOT });
  assert.match(seeded.stdout, /seeded 3 services/);
});

after(async () => {
  await discovery?.close();
  fixtures?.closeAllConnections();
  await new Promise((done) => fixtures?.close(() => done()));
});

test('the seed registers every catalog service and is idempotent', async () => {
  assert.deepEqual([...discovery.apps.keys()].sort(), [
    UNRESOLVABLE_SERVICE_ID, PORT_DISCOVERY_SERVICE_ID, UASL_SERVICE_ID,
  ].sort());
  const again = await exec(process.execPath, [
    SEED, '--discovery-url', discovery.url, '--fixtures-base-url', fixturesBase, '--wait-seconds', '5',
  ], { cwd: ROOT });
  assert.equal((again.stdout.match(/^updated: /gm) ?? []).length, 3);
  const rdf = JSON.parse(discovery.apps.get(UNRESOLVABLE_SERVICE_ID).domainAppRdf);
  assert.deepEqual(rdf['dcat:distribution'], [], 'an unresolvable service gets no Aspect Model');
});

test('Stage 2 returns exactly the Stage 1 answer, Cypher and digests', async () => {
  const stage1 = await runDemo({ serviceId: UASL_SERVICE_ID, intentPath: LANDING_PORTS_INTENT });
  const stage2 = await runDemo({
    serviceId: UASL_SERVICE_ID,
    intentPath: LANDING_PORTS_INTENT,
    discoveryUrl: discovery.url,
  });
  assert.equal(stage2.status, 'ok');
  for (const key of ['aspectUrn', 'aspectModelSha256', 'classes', 'executedCypher', 'params', 'columns', 'rows', 'graphPath', 'graphSha256']) {
    assert.deepEqual(stage2[key], stage1[key], key);
  }
  assert.equal(stage2.rows.length, 2);
  assert.equal(stage2.aspectModelSha256, sha256File(join(ROOT, UASL_ASPECT_MODEL)));
  assert.equal(stage2.aspectModelPath, `${fixturesBase}${UASL_DIR}/UASL_AspectModel.ttl`);
  assert.equal(stage2.discovery.instanceUrl, `${fixturesBase}${UASL_DIR}/UASL_Instance.ttl`);
  assert.equal(stage2.discovery.apiUrl, `${fixturesBase}${UASL_DIR}/UASL_API.ttl`);
});

test('the CLI answers through --discovery-url and exits 0', async () => {
  const run = await cli(['--service', UASL_SERVICE_ID, '--intent', LANDING_PORTS_INTENT, '--discovery-url', discovery.url]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /discovery:\s+http:\/\/127\.0\.0\.1:/);
  assert.match(run.stdout, /answer rows:\s+2/);
  assert.match(run.stdout, /South Heliport/);
});

test('an unregistered service and an unresolvable registration exit 2', async () => {
  const missing = await cli(['--service', 'http://www.example.com/none#Nope', '--intent', LANDING_PORTS_INTENT, '--discovery-url', discovery.url]);
  assert.equal(missing.status, 2);
  assert.match(missing.stdout, /not registered in the Discovery Service \(Domain application not found/);
  const unresolvable = await cli(['--service', UNRESOLVABLE_SERVICE_ID, '--intent', LANDING_PORTS_INTENT, '--discovery-url', discovery.url]);
  assert.equal(unresolvable.status, 2);
  assert.match(unresolvable.stdout, /Unresolved_API\.ttl declares no dcat:DataService the instance conforms to/);
});

test('an Intent with unknown vocabulary is rejected through Stage 2 with exit 3', async () => {
  const run = await cli(['--service', UASL_SERVICE_ID, '--intent', UNKNOWN_TERM_INTENT, '--discovery-url', discovery.url]);
  assert.equal(run.status, 3);
  assert.match(run.stdout, /unknown relationship: landsAt/);
});

test('an unreachable Discovery Service or an HTTP error exits 1', async () => {
  const closed = await cli(['--service', UASL_SERVICE_ID, '--intent', LANDING_PORTS_INTENT, '--discovery-url', 'http://127.0.0.1:9']);
  assert.equal(closed.status, 1);
  assert.match(closed.stderr, /cannot reach http:\/\/127\.0\.0\.1:9\/api\/v1\/uasl\/operations/);
  const notHttp = await cli(['--service', UASL_SERVICE_ID, '--intent', LANDING_PORTS_INTENT, '--discovery-url', 'file:///etc']);
  assert.equal(notHttp.status, 1);
  discovery.failWith = 500;
  try {
    const failed = await cli(['--service', UASL_SERVICE_ID, '--intent', LANDING_PORTS_INTENT, '--discovery-url', discovery.url]);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /findDomainApplication failed: HTTP 500/);
  } finally {
    discovery.failWith = null;
  }
});

test('registrations that cannot be followed are unresolved, never guessed', async (t) => {
  const original = discovery.apps.get(UASL_SERVICE_ID);
  t.after(() => discovery.apps.set(UASL_SERVICE_ID, original));
  const resolveWith = async (app) => {
    discovery.apps.set(UASL_SERVICE_ID, app);
    return runDemo({ serviceId: UASL_SERVICE_ID, intentPath: LANDING_PORTS_INTENT, discoveryUrl: discovery.url });
  };
  const fileInstance = uaslApp({ instance: { url: `file://${join(ROOT, 'ods', 'fixtures', UASL_DIR, 'UASL_Instance.ttl')}`, sha256: '0'.repeat(64) } });
  assert.match((await resolveWith(fileInstance)).reason, /instance file \(rdfs:isDefinedBy\) is not an http\(s\) URL/);
  const noModel = uaslApp({ aspectModels: [] });
  assert.match((await resolveWith(noModel)).reason, /no Aspect Model distribution registered/);
  const empty = uaslApp({ aspectModels: [{ urn: UASL_URN, url: `${fixturesBase}test/Empty_AspectModel.ttl`, sha256: sha256File(join(ROOT, 'ods', 'fixtures', 'test', 'Empty_AspectModel.ttl')) }] });
  assert.match((await resolveWith(empty)).reason, /does not declare urn:samm:com\.uasl\.service:1\.2\.0#UaslService as a samm:Aspect/);
  const notJson = { ...uaslApp(), domainAppRdf: 'not json' };
  assert.equal((await resolveWith(notJson)).status, 'unresolved');
});

test('an Aspect Model digest mismatch is an operational error', async (t) => {
  const original = discovery.apps.get(UASL_SERVICE_ID);
  t.after(() => discovery.apps.set(UASL_SERVICE_ID, original));
  discovery.apps.set(UASL_SERVICE_ID, uaslApp({
    aspectModels: [{ urn: UASL_URN, url: `${fixturesBase}${UASL_DIR}/UASL_AspectModel.ttl`, sha256: 'f'.repeat(64) }],
  }));
  const run = await cli(['--service', UASL_SERVICE_ID, '--intent', LANDING_PORTS_INTENT, '--discovery-url', discovery.url]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Aspect Model digest mismatch/);
});

test('retrieved bytes that load as an empty ontology are an error', async () => {
  const engine = await loadVendoredOntographia(ROOT);
  const bytes = readFileSync(join(ROOT, 'ods', 'fixtures', 'test', 'Empty_AspectModel.ttl'));
  assert.throws(
    () => loadAspectModelBytes(engine, bytes, { path: 'http://127.0.0.1/x/Empty_AspectModel.ttl', hint: 'Empty_AspectModel.ttl' }),
    /loaded as an empty ontology: http:\/\/127\.0\.0\.1\/x\/Empty_AspectModel\.ttl/,
  );
});

test('the fixture server serves only .ttl files under ods/fixtures', async () => {
  const get = (path) => fetch(new URL(path, fixturesBase)).then((response) => response.status);
  assert.equal(await get(`${UASL_DIR}/UASL_API.ttl`), 200);
  assert.equal(await get(`/fixtures/%2e%2e/catalog/static-catalog.json`), 404);
  assert.equal(await get(`/fixtures/..%2f..%2fpackage.json`), 404);
  assert.equal(await get(`/fixtures/sdk-for-semantics/LICENSE`), 404);
  assert.equal(await get('/healthz'), 200);
});

test('the compose file pins the upstream service and seeds through the fixture server', () => {
  const compose = parse(readFileSync(join(ROOT, 'ods', 'docker', 'compose.yaml'), 'utf8'));
  const uasl = compose.services.uasl;
  assert.equal(
    uasl.build.context,
    `https://github.com/open-dataspaces/L4-discovery-service.git#${L4_DISCOVERY_COMMIT}`,
  );
  assert.equal(uasl.build.dockerfile, 'discovery-service/uasl/Dockerfile');
  assert.equal(uasl.environment.PORT, 8085);
  assert.equal(uasl.depends_on.mysql.condition, 'service_healthy');
  assert.match(compose.services.mysql.image, /^mysql:8\.0@sha256:[0-9a-f]{64}$/);
  for (const name of ['fixtures', 'seed']) {
    assert.match(compose.services[name].image, /^node:22-alpine@sha256:[0-9a-f]{64}$/);
    assert.deepEqual(compose.services[name].volumes, ['../:/repo/ods:ro']);
  }
  for (const name of ['uasl', 'fixtures']) {
    for (const port of compose.services[name].ports) assert.match(port, /^127\.0\.0\.1:/);
  }
  const seed = compose.services.seed.command;
  assert.equal(seed[1], 'ods/docker/seed.mjs');
  assert.equal(seed[seed.indexOf('--discovery-url') + 1], 'http://uasl:8085');
  assert.equal(compose.services.seed.depends_on.uasl.condition, 'service_healthy');
});
