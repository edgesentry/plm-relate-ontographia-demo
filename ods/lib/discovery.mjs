// Stage 2 discovery client: find a service through a running ODS L4
// Discovery Service and retrieve its SAMM Aspect Model through the
// connection metadata the registration points to.
//
// The Discovery Service contract used here is the one implemented by
// open-dataspaces/L4-discovery-service (discovery-service/uasl, commit
// 69c8600f5089d7b4ce6d83489d538acea8d0c92e):
//
//   GET  /api/v1/uasl             -> 200 {"service": "Uasl Discovery Service", "status": "ok"}
//   POST /api/v1/uasl/operations  JSON-RPC 2.0, methods registerDomainApplication,
//        findDomainApplication, updateDomainApplication (and resource methods).
//   findDomainApplication of an unknown id -> HTTP 404 whose body is the
//        JSON-RPC error (code -32001), wrapped as [error, 404] by the server.
//
// Each ODS service is registered as one domain application: domainAppId is
// the service instance IRI and domainAppRdf is a JSON-LD string (see
// buildDomainApplication) naming the instance file, the API file and the
// Aspect Model distribution with sha256 checksums. Resolution never guesses:
// every step that does not match exactly is reported as unresolved.

import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { declaredAspectUrns, resolveService, serviceConformsTo } from './catalog.mjs';
import { expandTerm, parseDocument, parsePrefixes } from './turtle.mjs';

/** Pinned upstream commit of open-dataspaces/L4-discovery-service. */
export const L4_DISCOVERY_COMMIT = '69c8600f5089d7b4ce6d83489d538acea8d0c92e';
export const HEALTH_PATH = '/api/v1/uasl';
export const OPERATIONS_PATH = '/api/v1/uasl/operations';
/** JSON-RPC error code the upstream service uses for "not found". */
export const NOT_FOUND_CODE = -32001;

export const JSONLD_CONTEXT = Object.freeze({
  dcat: 'http://www.w3.org/ns/dcat#',
  dcterms: 'http://purl.org/dc/terms/',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  spdx: 'http://spdx.org/rdf/terms#',
});
const DATA_SERVICE = 'http://www.w3.org/ns/dcat#DataService';
const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

/** Reported outcome for a registration that cannot be followed. */
class Unresolved extends Error {}

/**
 * Parse an http(s) URL without credentials.
 *
 * @param {unknown} value
 * @returns {URL | null}
 */
export function safeHttpUrl(value) {
  if (typeof value !== 'string' || value === '') return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url;
}

function checksumNode(sha256) {
  return {
    'spdx:algorithm': { '@id': 'spdx:checksumAlgorithm_sha256' },
    'spdx:checksumValue': sha256,
  };
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The registerDomainApp / updateDomainApp payload for one ODS service.
 *
 * @param {{ serviceId: string, title: string,
 *   instance: { url: string, sha256: string }, api: { url: string, sha256: string },
 *   aspectModels: Array<{ urn: string, url: string, sha256: string }> }} record
 * @returns {{ domainAppId: string, domainAppName: string, domainAppDescription: string, domainAppRdf: string }}
 */
export function buildDomainApplication(record) {
  const rdf = {
    '@context': JSONLD_CONTEXT,
    '@id': record.serviceId,
    '@type': 'dcat:DataService',
    'dcterms:title': record.title,
    'rdfs:isDefinedBy': { '@id': record.instance.url, 'spdx:checksum': checksumNode(record.instance.sha256) },
    'dcat:endpointDescription': { '@id': record.api.url, 'spdx:checksum': checksumNode(record.api.sha256) },
    'dcat:distribution': record.aspectModels.map((model) => ({
      '@type': 'dcat:Distribution',
      'dcterms:conformsTo': { '@id': model.urn },
      'dcat:mediaType': 'text/turtle',
      'dcat:downloadURL': { '@id': model.url },
      'spdx:checksum': checksumNode(model.sha256),
    })),
  };
  return {
    domainAppId: record.serviceId,
    domainAppName: record.title,
    domainAppDescription: 'ODS Data Exchange Service registered for ODS Demo 1 Stage 2',
    domainAppRdf: JSON.stringify(rdf),
  };
}

/**
 * Registration payloads for every static-catalog service, pointing at the
 * fixture files served under `fixturesBaseUrl` (which maps to ods/fixtures/).
 * The provider side states the Aspect Model through Stage 1 resolution, so a
 * service Stage 1 cannot resolve is registered without any distribution.
 *
 * @param {{ services: Array<{ serviceId: string, title: string, instance: string, api: string }> }} catalog
 * @param {{ fixturesBaseUrl: string, root: string }} options
 */
export function domainApplicationsFor(catalog, { fixturesBaseUrl, root }) {
  const base = safeHttpUrl(fixturesBaseUrl);
  if (!base) throw new Error(`fixtures base URL must be http(s): ${fixturesBaseUrl}`);
  const fixturesRoot = join(root, 'ods', 'fixtures');
  const fileRef = (relPath) => ({
    url: new URL(relPath, base.href.endsWith('/') ? base.href : `${base.href}/`).href,
    sha256: sha256Hex(readFileSync(join(fixturesRoot, relPath))),
  });
  return catalog.services.map((entry) => {
    const resolution = resolveService(catalog, entry.serviceId, fixturesRoot);
    const aspectModels = [];
    if (resolution.status === 'resolved') {
      const relPath = resolution.aspectModelPath.replace(/^ods\/fixtures\//, '');
      aspectModels.push({ urn: resolution.aspectUrn, ...fileRef(relPath) });
    }
    return buildDomainApplication({
      serviceId: entry.serviceId,
      title: entry.title,
      instance: fileRef(entry.instance),
      api: fileRef(entry.api),
      aspectModels,
    });
  });
}

async function fetchLimited(url, init = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const cause = error?.cause?.code ?? error?.cause?.message ?? error?.message;
    throw new Error(`cannot reach ${url instanceof URL ? url.href : url}: ${cause}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error(`response from ${url} exceeds ${MAX_BYTES} bytes`);
  }
  return { status: response.status, ok: response.ok, bytes };
}

/**
 * One JSON-RPC 2.0 call to the Discovery Service.
 *
 * @param {string} discoveryUrl Base URL, e.g. http://localhost:8085
 * @param {string} method
 * @param {object} params
 * @returns {Promise<{ notFound: true, message: string } | { notFound: false, result: any }>}
 * @throws {Error} For transport failures, non-JSON bodies and other errors.
 */
export async function discoveryRpc(discoveryUrl, method, params) {
  const base = safeHttpUrl(discoveryUrl);
  if (!base) throw new Error(`--discovery-url must be an http(s) URL: ${discoveryUrl}`);
  const endpoint = new URL(OPERATIONS_PATH, base);
  const response = await fetchLimited(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  let body;
  try {
    body = JSON.parse(Buffer.from(response.bytes).toString('utf8'));
  } catch {
    throw new Error(`Discovery Service ${method} returned HTTP ${response.status} with a non-JSON body`);
  }
  // The upstream server wraps 404 errors as [errorObject, 404].
  const envelope = Array.isArray(body) ? body[0] : body;
  const error = envelope?.error;
  if (error && error.code === NOT_FOUND_CODE && response.status === 404) {
    return { notFound: true, message: String(error.message ?? 'not found') };
  }
  if (!response.ok || error) {
    const detail = error?.message ?? envelope?.title ?? '';
    throw new Error(`Discovery Service ${method} failed: HTTP ${response.status} ${detail}`.trim());
  }
  return { notFound: false, result: envelope?.result };
}

function refUrl(node, what) {
  const url = safeHttpUrl(node?.['@id']);
  if (!url) throw new Unresolved(`the registration's ${what} is not an http(s) URL`);
  return url;
}

function declaredSha256(node) {
  const checksum = node?.['spdx:checksum'];
  if (checksum === undefined) return null;
  const value = checksum?.['spdx:checksumValue'];
  if (checksum?.['spdx:algorithm']?.['@id'] !== 'spdx:checksumAlgorithm_sha256' ||
      typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Unresolved('the registration declares a malformed spdx:checksum');
  }
  return value;
}

async function retrieve(url, expectedSha256, what) {
  const response = await fetchLimited(url);
  if (!response.ok) throw new Error(`retrieving ${what} ${url.href} failed: HTTP ${response.status}`);
  const sha256 = sha256Hex(response.bytes);
  if (expectedSha256 !== null && sha256 !== expectedSha256) {
    throw new Error(`${what} digest mismatch for ${url.href}: registration says ${expectedSha256}, found ${sha256}`);
  }
  return { bytes: response.bytes, text: Buffer.from(response.bytes).toString('utf8'), sha256 };
}

function declaresDataService(text, iris) {
  const prefixes = parsePrefixes(text);
  return parseDocument(text).some(
    (statement) =>
      iris.includes(statement.subjectIri) &&
      statement.types.some((token) => expandTerm(token, prefixes) === DATA_SERVICE),
  );
}

/**
 * Resolve a service through the Discovery Service and retrieve its Aspect Model.
 *
 * @param {string} discoveryUrl
 * @param {string} serviceId
 * @returns {Promise<{ status: 'resolved', serviceId: string, aspectUrn: string,
 *   aspectModelUrl: string, bytes: Uint8Array, instanceUrl: string, apiUrl: string } |
 *   { status: 'unresolved', serviceId: string, reason: string }>}
 * @throws {Error} For operational failures: unreachable service, HTTP errors,
 *   digest mismatches.
 */
export async function resolveServiceViaDiscovery(discoveryUrl, serviceId) {
  const found = await discoveryRpc(discoveryUrl, 'findDomainApplication', { domainAppId: serviceId });
  if (found.notFound) {
    return { status: 'unresolved', serviceId, reason: `not registered in the Discovery Service (${found.message})` };
  }
  try {
    const app = found.result?.foundDomainApp;
    if (app?.domainAppId !== serviceId) throw new Unresolved('the Discovery Service returned a different domainAppId');
    let rdf;
    try {
      rdf = JSON.parse(app.domainAppRdf);
    } catch {
      throw new Unresolved('domainAppRdf is not valid JSON-LD');
    }
    for (const [prefix, iri] of Object.entries(JSONLD_CONTEXT)) {
      if (rdf?.['@context']?.[prefix] !== iri) throw new Unresolved(`domainAppRdf @context does not map ${prefix}: to ${iri}`);
    }
    if (rdf['@id'] !== serviceId) throw new Unresolved('domainAppRdf @id is not the requested serviceId');

    const instanceNode = rdf['rdfs:isDefinedBy'];
    const instanceUrl = refUrl(instanceNode, 'instance file (rdfs:isDefinedBy)');
    const instance = await retrieve(instanceUrl, declaredSha256(instanceNode), 'instance file');
    const described = serviceConformsTo(instance.text, serviceId);
    if (!described.described) throw new Unresolved(`the instance file ${instanceUrl.href} does not describe this serviceId`);

    const apiNode = rdf['dcat:endpointDescription'];
    const apiUrl = refUrl(apiNode, 'API file (dcat:endpointDescription)');
    const api = await retrieve(apiUrl, declaredSha256(apiNode), 'API file');
    if (!declaresDataService(api.text, described.conformsTo)) {
      throw new Unresolved(`the API file ${apiUrl.href} declares no dcat:DataService the instance conforms to`);
    }

    const aspectUrns = described.conformsTo.filter((iri) => iri.startsWith('urn:samm:'));
    if (aspectUrns.length === 0) throw new Unresolved('the service declares no urn:samm: aspect URN through dcterms:conformsTo');
    const distributions = Array.isArray(rdf['dcat:distribution']) ? rdf['dcat:distribution'] : [];
    const matches = distributions.filter((node) => aspectUrns.includes(node?.['dcterms:conformsTo']?.['@id']));
    if (matches.length !== 1) {
      const prefix = matches.length === 0 ? 'no Aspect Model distribution' : `ambiguous: ${matches.length} Aspect Model distributions`;
      throw new Unresolved(`${prefix} registered for ${aspectUrns.join(', ')}`);
    }
    const aspectUrn = matches[0]['dcterms:conformsTo']['@id'];
    const aspectNode = { ...matches[0], '@id': matches[0]['dcat:downloadURL']?.['@id'] };
    const aspectUrl = refUrl(aspectNode, 'Aspect Model distribution (dcat:downloadURL)');
    const expected = declaredSha256(aspectNode);
    if (expected === null) throw new Unresolved('the Aspect Model distribution declares no sha256 checksum');
    const aspect = await retrieve(aspectUrl, expected, 'Aspect Model');
    if (!declaredAspectUrns(aspect.text).includes(aspectUrn)) {
      throw new Unresolved(`the retrieved Aspect Model ${aspectUrl.href} does not declare ${aspectUrn} as a samm:Aspect`);
    }
    return {
      status: 'resolved',
      serviceId,
      aspectUrn,
      aspectModelUrl: aspectUrl.href,
      bytes: aspect.bytes,
      instanceUrl: instanceUrl.href,
      apiUrl: apiUrl.href,
    };
  } catch (error) {
    if (error instanceof Unresolved) return { status: 'unresolved', serviceId, reason: error.message };
    throw error;
  }
}
