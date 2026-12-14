// Shared constants for the /ods/ demo tests. The glob `ods/test/*.test.mjs`
// only picks up `.test.mjs` files, so this module is never run standalone.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Repository root. */
export const ROOT = resolve(HERE, '..', '..');

/** Catalog entries, by service instance IRI. */
export const UASL_SERVICE_ID = 'http://www.uasl.com/instance#UaslServiceProd';
export const PORT_DISCOVERY_SERVICE_ID = 'http://www.example.com/myservice/instance#MyServiceProd';
export const UNRESOLVABLE_SERVICE_ID =
  'http://www.example.com/unresolved-instance#UnresolvableServiceProd';

/** Pinned Aspect Model paths, relative to the repository root. */
export const UASL_ASPECT_MODEL =
  'ods/fixtures/sdk-for-semantics/UASL_AspectModel/UASL_AspectModel.ttl';
export const PORT_DISCOVERY_ASPECT_MODEL =
  'ods/fixtures/sdk-for-semantics/DiscoveryService/PortDiscoveryService/PortDiscoveryService_AspectModel.ttl';

/** Committed Intent and sample-graph paths, relative to the repository root. */
export const LANDING_PORTS_INTENT = 'ods/intents/uasl-landing-ports.json';
export const UNKNOWN_TERM_INTENT = 'ods/intents/uasl-unknown-term.json';
export const SAMPLE_GRAPH = 'ods/graph/uasl-sample.graph.json';

/**
 * sha256 of a file's bytes.
 *
 * @param {string} path
 * @returns {string}
 */
export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
