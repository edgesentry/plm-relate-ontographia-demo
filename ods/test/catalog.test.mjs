// Catalog resolution from the recorded static list to a pinned Aspect Model,
// plus every reported-unresolved case. The reader must resolve through
// dcterms:conformsTo and the declared samm:Aspect IRI — never through
// filename similarity.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { loadCatalog, resolveService } from '../lib/catalog.mjs';
import {
  PORT_DISCOVERY_SERVICE_ID,
  ROOT,
  UASL_ASPECT_MODEL,
  UASL_SERVICE_ID,
  UNRESOLVABLE_SERVICE_ID,
  PORT_DISCOVERY_ASPECT_MODEL,
} from './helpers.mjs';

const catalog = loadCatalog();
const fixturesRoot = join(ROOT, 'ods', 'fixtures');

// A scratch fixtures tree for the branches the committed catalog cannot
// reach (ambiguous declarations, non-samm conformsTo).
const scratch = mkdtempSync(join(tmpdir(), 'ods-catalog-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

test('the recorded catalog is well formed and its files exist', () => {
  assert.ok(Array.isArray(catalog.services));
  assert.ok(catalog.services.length >= 3);
  for (const entry of catalog.services) {
    assert.equal(typeof entry.serviceId, 'string');
    assert.equal(typeof entry.title, 'string');
    assert.equal(typeof entry.instance, 'string');
    assert.equal(typeof entry.api, 'string');
    assert.ok(existsSync(join(fixturesRoot, entry.instance)), entry.instance);
    assert.ok(existsSync(join(fixturesRoot, entry.api)), entry.api);
  }
});

test('UASL resolves to the pinned UASL Aspect Model', () => {
  const result = resolveService(catalog, UASL_SERVICE_ID, fixturesRoot);
  assert.deepEqual(result, {
    status: 'resolved',
    serviceId: UASL_SERVICE_ID,
    aspectUrn: 'urn:samm:com.uasl.service:1.2.0#UaslService',
    aspectModelPath: UASL_ASPECT_MODEL,
  });
});

test('PortDiscovery resolves to the pinned PortDiscoveryService Aspect Model', () => {
  const result = resolveService(catalog, PORT_DISCOVERY_SERVICE_ID, fixturesRoot);
  assert.deepEqual(result, {
    status: 'resolved',
    serviceId: PORT_DISCOVERY_SERVICE_ID,
    aspectUrn: 'urn:samm:com.discovery.port:1.0.0#PortDiscoveryService',
    aspectModelPath: PORT_DISCOVERY_ASPECT_MODEL,
  });
});

test('the deliberately unresolvable entry is reported unresolved', () => {
  const result = resolveService(catalog, UNRESOLVABLE_SERVICE_ID, fixturesRoot);
  assert.equal(result.status, 'unresolved');
  assert.equal(result.serviceId, UNRESOLVABLE_SERVICE_ID);
  assert.match(result.reason, /no pinned \*_AspectModel\.ttl declares/);
  assert.match(result.reason, /urn:samm:com\.example\.unresolved:1\.0\.0#UnresolvableService/);
});

test('an unknown serviceId is reported unresolved', () => {
  const result = resolveService(catalog, 'http://www.uasl.com/instance#NoSuchService', fixturesRoot);
  assert.deepEqual(result, {
    status: 'unresolved',
    serviceId: 'http://www.uasl.com/instance#NoSuchService',
    reason: 'unknown serviceId: no such entry in the static catalog',
  });
});

test('a serviceId absent from its instance file is unresolved: no filename fallback', () => {
  // The entry points at the real UASL instance file, but names a serviceId
  // that file does not describe. Resolution must not "guess" UASL from the
  // file name.
  const synthetic = {
    services: [
      {
        serviceId: 'http://www.uasl.com/instance#NotInTheFile',
        title: 'synthetic',
        instance: 'sdk-for-semantics/UASL_AspectModel/UASL_Instance.ttl',
        api: 'sdk-for-semantics/UASL_AspectModel/UASL_API.ttl',
      },
    ],
  };
  const result = resolveService(synthetic, 'http://www.uasl.com/instance#NotInTheFile', fixturesRoot);
  assert.equal(result.status, 'unresolved');
  assert.match(result.reason, /does not describe this serviceId/);
});

test('a service with no urn:samm: conformsTo value is unresolved', () => {
  const instance = [
    '@prefix api: <https://scratch.example.com/api#> .',
    '@prefix dcterms: <http://purl.org/dc/terms/> .',
    '@prefix inst: <http://scratch.example.com/instance#> .',
    '@prefix ods: <https://github.com/open-dataspaces/SDK-for-semantics/> .',
    '',
    'inst:ApiOnlyService a ods:DataExchangeService ;',
    '    dcterms:conformsTo api:SomeWebService .',
    '',
  ].join('\n');
  writeFileSync(join(scratch, 'ApiOnly_Instance.ttl'), instance);
  const synthetic = {
    services: [
      {
        serviceId: 'http://scratch.example.com/instance#ApiOnlyService',
        title: 'synthetic',
        instance: 'ApiOnly_Instance.ttl',
        api: 'ApiOnly_Instance.ttl',
      },
    ],
  };
  const result = resolveService(synthetic, 'http://scratch.example.com/instance#ApiOnlyService', scratch);
  assert.equal(result.status, 'unresolved');
  assert.match(result.reason, /declares no urn:samm: aspect URN/);
});

test('two pinned Aspect Models declaring the same URN are unresolved, not guessed', () => {
  const model = (urn) =>
    [
      `@prefix samm: <urn:samm:org.eclipse.esmf.samm:meta-model:2.1.0#> .`,
      `@prefix : <${urn}> .`,
      '',
      ':SharedService a samm:Aspect ;',
      '   samm:preferredName "Shared"@en ;',
      '   samm:properties ( ) .',
      '',
    ].join('\n');
  const instance = [
    '@prefix dcterms: <http://purl.org/dc/terms/> .',
    '@prefix inst: <http://scratch.example.com/instance#> .',
    '@prefix ods: <https://github.com/open-dataspaces/SDK-for-semantics/> .',
    '@prefix service: <urn:samm:com.example.shared:1.0.0#> .',
    '',
    'inst:SharedServiceProd a ods:DataExchangeService ;',
    '    dcterms:conformsTo service:SharedService .',
    '',
  ].join('\n');
  writeFileSync(join(scratch, 'SharedOne_AspectModel.ttl'), model('urn:samm:com.example.shared:1.0.0#'));
  writeFileSync(join(scratch, 'SharedTwo_AspectModel.ttl'), model('urn:samm:com.example.shared:1.0.0#'));
  writeFileSync(join(scratch, 'Shared_Instance.ttl'), instance);
  const synthetic = {
    services: [
      {
        serviceId: 'http://scratch.example.com/instance#SharedServiceProd',
        title: 'synthetic',
        instance: 'Shared_Instance.ttl',
        api: 'Shared_Instance.ttl',
      },
    ],
  };
  const result = resolveService(
    synthetic,
    'http://scratch.example.com/instance#SharedServiceProd',
    scratch,
  );
  assert.equal(result.status, 'unresolved');
  assert.match(result.reason, /ambiguous: 2 pinned Aspect Model declarations match/);
});
