// Aspect Model loading through the published SAMM-capable WASM in
// node_modules: both pinned models yield their classes, and a SAMM file with
// no Aspect/Entity is an error.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadAspectModel } from '../lib/aspect.mjs';
import {
  ONTOGRAPHIA_WASM_RELPATH,
  loadOntographiaEngine,
} from '../lib/engine.mjs';
import {
  PORT_DISCOVERY_ASPECT_MODEL,
  ROOT,
  UASL_ASPECT_MODEL,
  sha256File,
} from './helpers.mjs';

const engine = await loadOntographiaEngine();

test('the engine loads published @edgesentry/ontographia-wasm from node_modules', () => {
  assert.equal(
    ONTOGRAPHIA_WASM_RELPATH,
    'node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm',
  );
  assert.ok(!ONTOGRAPHIA_WASM_RELPATH.includes('ods/vendor/ontographia-wasm'));
  assert.equal(existsSync(join(ROOT, ONTOGRAPHIA_WASM_RELPATH)), true);
  assert.equal(existsSync(join(ROOT, 'ods/vendor/ontographia-wasm')), false);
  const pkg = JSON.parse(
    readFileSync(join(ROOT, 'node_modules/@edgesentry/ontographia-wasm/package.json'), 'utf8'),
  );
  assert.equal(pkg.name, '@edgesentry/ontographia-wasm');
  assert.equal(engine.abiVersion, 1);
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
