// End-to-end Stage 1 runs over the committed fixtures, calling the same
// pipeline the CLI uses: a valid Intent returns the exact answer rows with
// parameter-bound Cypher and the source Aspect Model digest; an Intent with
// vocabulary outside the model is rejected before anything is executed.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDemo } from '../lib/run.mjs';
import {
  LANDING_PORTS_INTENT,
  ROOT,
  SAMPLE_GRAPH,
  UASL_ASPECT_MODEL,
  UASL_SERVICE_ID,
  UNRESOLVABLE_SERVICE_ID,
  UNKNOWN_TERM_INTENT,
  sha256File,
} from './helpers.mjs';

// The synthetic sample graph pins reservation 0f9c2b8a (takeoff at the North
// Heliport, landing at the South Heliport) and reservation 2fd0a1c3 (landing
// at the East Rooftop Pad). Landing is usageType 2.
const EXPECTED_LANDING_ROWS = [
  {
    port_id: '550e8400-e29b-41d4-a716-446655440022',
    port_name: 'South Heliport',
    reservation_id: '0f9c2b8a-7d21-4b0f-9b6d-9c1a6d2e8a11',
  },
  {
    port_id: '550e8400-e29b-41d4-a716-446655440023',
    port_name: 'East Rooftop Pad',
    reservation_id: '2fd0a1c3-85b4-4e92-b1d6-9e3f7c8a5b23',
  },
];

test('a valid Intent runs end to end and answers from the sample graph', async () => {
  const result = await runDemo({
    serviceId: UASL_SERVICE_ID,
    intentPath: LANDING_PORTS_INTENT,
  });

  assert.equal(result.status, 'ok');
  assert.equal(result.serviceId, UASL_SERVICE_ID);
  assert.equal(result.aspectUrn, 'urn:samm:com.uasl.service:1.2.0#UaslService');
  // The source Aspect Model file path and its sha256, as recorded.
  assert.equal(result.aspectModelPath, UASL_ASPECT_MODEL);
  assert.equal(result.aspectModelSha256, sha256File(join(ROOT, UASL_ASPECT_MODEL)));
  assert.equal(result.intentPath, LANDING_PORTS_INTENT);
  // The sample graph the rows came from, with its verified digest.
  assert.equal(result.graphPath, SAMPLE_GRAPH);
  assert.equal(result.graphSha256, sha256File(join(ROOT, SAMPLE_GRAPH)));

  // Parameter-bound Cypher: the filter value is a parameter, not a literal.
  assert.ok(result.executedCypher.includes('$param_0'), 'query must use a parameter');
  assert.doesNotMatch(result.executedCypher, /usageType\s*=\s*2\b/);
  assert.deepEqual(result.params, { param_0: 2 });
  assert.deepEqual(result.columns, ['reservation_id', 'port_id', 'port_name']);

  // The exact answer rows from the committed sample graph.
  assert.deepEqual(result.rows, EXPECTED_LANDING_ROWS);
});

test('the --json CLI shape of the same run is the same plain object', async () => {
  const result = await runDemo({
    serviceId: UASL_SERVICE_ID,
    intentPath: LANDING_PORTS_INTENT,
  });
  // runDemo returns only JSON-safe values, so the CLI --json output is this
  // object verbatim.
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('an Intent with unknown vocabulary is rejected before execution', async () => {
  const result = await runDemo({
    serviceId: UASL_SERVICE_ID,
    intentPath: UNKNOWN_TERM_INTENT,
  });
  assert.equal(result.status, 'rejected');
  assert.equal(result.serviceId, UASL_SERVICE_ID);
  // The rejection names the unknown term from the Intent.
  assert.match(result.error, /unknown relationship: landsAt/);
  // Nothing was executed: no Cypher and no rows exist in the result.
  assert.equal('executedCypher' in result, false);
  assert.equal('rows' in result, false);
  assert.equal('params' in result, false);
});

test('the unresolvable catalog entry is reported, not guessed', async () => {
  const result = await runDemo({
    serviceId: UNRESOLVABLE_SERVICE_ID,
    intentPath: LANDING_PORTS_INTENT,
  });
  assert.equal(result.status, 'unresolved');
  assert.equal(result.serviceId, UNRESOLVABLE_SERVICE_ID);
  assert.match(result.reason, /no pinned \*_AspectModel\.ttl declares/);
});

test('an unknown serviceId is reported unresolved', async () => {
  const result = await runDemo({
    serviceId: 'http://www.uasl.com/instance#NoSuchService',
    intentPath: LANDING_PORTS_INTENT,
  });
  assert.equal(result.status, 'unresolved');
  assert.match(result.reason, /unknown serviceId/);
});

test('a UASL Intent is rejected against the PortDiscovery vocabulary', async () => {
  // Cross-service: the same Intent compiled against a different loaded
  // Aspect Model has unknown vocabulary and must be rejected.
  const result = await runDemo({
    serviceId: 'http://www.example.com/myservice/instance#MyServiceProd',
    intentPath: LANDING_PORTS_INTENT,
  });
  assert.equal(result.status, 'rejected');
  assert.match(result.error, /unknown class: UaslReservationListItemEntity/);
  assert.equal('executedCypher' in result, false);
});
