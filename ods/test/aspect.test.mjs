// Aspect Model loading through the vendored SAMM-capable WASM: both pinned
// models yield their classes, a SAMM file with no Aspect/Entity is an error,
// and the vendored-module digest is verified before use.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadAspectModel } from '../lib/aspect.mjs';
import {
  ONTOGRAPHIA_WASM_SHA256,
  loadVendoredOntographia,
  verifyVendoredOntographia,
} from '../lib/engine.mjs';
import {
  PORT_DISCOVERY_ASPECT_MODEL,
  ROOT,
  UASL_ASPECT_MODEL,
  sha256File,
} from './helpers.mjs';

const engine = await loadVendoredOntographia();

test('the vendored Ontographia module matches its pinned digest and ABI', async () => {
  assert.equal(verifyVendoredOntographia(ROOT), ONTOGRAPHIA_WASM_SHA256);
  // The digest must also be the one the vendored provenance note records.
  const provenance = readFileSync(
    join(ROOT, 'ods/vendor/ontographia-wasm/PROVENANCE.md'),
    'utf8',
  );
  assert.ok(provenance.includes(ONTOGRAPHIA_WASM_SHA256));
  assert.equal(engine.abiVersion, 1);
});

test('the vendored-wasm digest check fails on a wrong digest', async () => {
  const wrongDigest = '0'.repeat(64);
  await assert.rejects(
    () => loadVendoredOntographia(ROOT, wrongDigest),
    /vendored Ontographia WASM digest mismatch/,
  );
  assert.throws(
    () => verifyVendoredOntographia(ROOT, wrongDigest),
    /vendored Ontographia WASM digest mismatch/,
  );
});

test('the UASL Aspect Model loads with its full class list', () => {
  const aspect = loadAspectModel(engine, UASL_ASPECT_MODEL);
  assert.equal(aspect.path, UASL_ASPECT_MODEL);
  assert.equal(aspect.hint, 'UASL_AspectModel.ttl');
  assert.equal(aspect.sha256, sha256File(join(ROOT, UASL_ASPECT_MODEL)));
  assert.equal(aspect.text, readFileSync(join(ROOT, UASL_ASPECT_MODEL), 'utf8'));
  // The SAMM adapter maps the pinned UASL model to the Aspect plus every
  // Entity it declares.
  assert.equal(aspect.classes.length, 43);
  for (const className of ['UaslService', 'UaslReservationListItemEntity', 'PortListElementEntity']) {
    assert.ok(aspect.classes.includes(className), `missing class ${className}`);
  }
});

test('the PortDiscoveryService Aspect Model loads with its full class list', () => {
  const aspect = loadAspectModel(engine, PORT_DISCOVERY_ASPECT_MODEL);
  assert.equal(aspect.path, PORT_DISCOVERY_ASPECT_MODEL);
  assert.equal(aspect.hint, 'PortDiscoveryService_AspectModel.ttl');
  assert.equal(aspect.sha256, sha256File(join(ROOT, PORT_DISCOVERY_ASPECT_MODEL)));
  assert.equal(aspect.classes.length, 11);
  for (const className of [
    'PortDiscoveryService',
    'FoundResource',
    'Resource',
    'DomainApp',
    'Criteria',
    'GeoPoint',
  ]) {
    assert.ok(aspect.classes.includes(className), `missing class ${className}`);
  }
});

test('a SAMM file with no Aspect and no Entity is an error, never a load', () => {
  assert.throws(
    () => loadAspectModel(engine, 'ods/fixtures/test/Empty_AspectModel.ttl'),
    (error) =>
      error instanceof Error &&
      error.message ===
        'Aspect Model loaded as an empty ontology: ods/fixtures/test/Empty_AspectModel.ttl',
  );
});

test('connection metadata is not an Aspect Model: the instance file loads empty', () => {
  // The API/Instance files are recorded connection metadata. Loading one as
  // an ontology yields no classes, which must be reported as an error.
  assert.throws(
    () => loadAspectModel(engine, 'ods/fixtures/sdk-for-semantics/UASL_AspectModel/UASL_Instance.ttl'),
    /Aspect Model loaded as an empty ontology/,
  );
});
