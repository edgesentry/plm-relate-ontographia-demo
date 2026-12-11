// The sample graph sidecar and the deterministic build: the committed
// uasl-sample.graph.json matches its .sha256 sidecar, the demo runtime
// verifies the digest before loading, the builder script reproduces the
// committed bytes exactly, and the content uses only UASL Aspect Model
// vocabulary.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { loadSampleGraph } from '../lib/run.mjs';
import { ROOT, SAMPLE_GRAPH, sha256File } from './helpers.mjs';

const graphPath = join(ROOT, SAMPLE_GRAPH);
const sidecarPath = `${graphPath}.sha256`;
const buildScript = join(ROOT, 'ods', 'scripts', 'build-sample-graph.mjs');

// The properties the pinned UASL Aspect Model declares on the two classes
// the sample graph uses.
const ALLOWED_PROPERTIES = {
  UaslReservationListItemEntity: new Set([
    'requestId', 'operatorId', 'flightPurpose', 'status', 'totalAmount',
    'estimatedAt', 'reservedAt', 'updatedAt', 'uaslSectionsResponse',
    'vehicleListElements', 'portListElements',
  ]),
  PortListElementEntity: new Set([
    'portId', 'reservationId', 'name', 'usageType', 'amount',
  ]),
};

after(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
  scratchDirs.length = 0;
});

/** @type {string[]} */
const scratchDirs = [];

test('the committed sample graph matches its sha256 sidecar', () => {
  const sidecar = readFileSync(sidecarPath, 'utf8');
  assert.match(sidecar, /^ods-uasl-sample-graph-v1 sha256:[0-9a-f]{64}\n$/);
  assert.equal(sha256File(graphPath), sidecar.match(/sha256:([0-9a-f]{64})/)[1]);
});

test('the runtime verifies the digest before loading the graph', () => {
  const sample = loadSampleGraph(graphPath);
  assert.equal(sample.sha256, sha256File(graphPath));
  assert.ok(Array.isArray(sample.graph.nodes));
  assert.ok(Array.isArray(sample.graph.edges));

  // A tampered sidecar must stop the load.
  const scratch = mkdtempSync(join(tmpdir(), 'ods-graph-'));
  scratchDirs.push(scratch);
  writeFileSync(join(scratch, 'uasl-sample.graph.json'), readFileSync(graphPath));
  writeFileSync(
    join(scratch, 'uasl-sample.graph.json.sha256'),
    'ods-uasl-sample-graph-v1 sha256:' + '0'.repeat(64) + '\n',
  );
  assert.throws(
    () => loadSampleGraph(join(scratch, 'uasl-sample.graph.json')),
    /sample graph digest mismatch/,
  );
});

test('the build script reproduces the committed bytes exactly', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ods-graph-build-'));
  scratchDirs.push(scratch);
  const run = spawnSync(process.execPath, [buildScript, '--out', scratch], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(run.error, undefined, 'the build script must start');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(
    readFileSync(join(scratch, 'uasl-sample.graph.json')).toString('utf8'),
    readFileSync(graphPath).toString('utf8'),
    'the regenerated graph must be byte-identical',
  );
  assert.equal(
    readFileSync(join(scratch, 'uasl-sample.graph.json.sha256')).toString('utf8'),
    readFileSync(sidecarPath).toString('utf8'),
    'the regenerated sidecar must be byte-identical',
  );
});

test('the sample graph is clearly synthetic and stays inside the model', () => {
  const graph = JSON.parse(readFileSync(graphPath, 'utf8'));

  // Clearly labeled as a synthetic sample, with no claim of real data.
  assert.equal(graph.format, 'ods-uasl-sample-graph-v1');
  assert.match(graph.note, /[Ss]ynthetic/);

  // Only classes from the UASL Aspect Model, in the size the brief pins.
  const classes = graph.nodes.map((node) => node.class);
  for (const className of classes) {
    assert.ok(className in ALLOWED_PROPERTIES, `unknown class ${className}`);
  }
  assert.equal(classes.filter((name) => name === 'UaslReservationListItemEntity').length, 3);
  assert.equal(classes.filter((name) => name === 'PortListElementEntity').length, 4);

  // Only properties the model declares on each class.
  for (const node of graph.nodes) {
    for (const key of Object.keys(node.properties)) {
      assert.ok(
        ALLOWED_PROPERTIES[node.class].has(key),
        `property ${key} is not declared on ${node.class}`,
      );
    }
  }

  // Only the portListElements relationship, with usageType 1 (Takeoff) or
  // 2 (Landing).
  for (const edge of graph.edges) {
    assert.equal(edge.type, 'portListElements');
    assert.equal(edge.from.class, 'UaslReservationListItemEntity');
    assert.equal(edge.from.property, 'requestId');
    assert.equal(edge.to.class, 'PortListElementEntity');
    assert.equal(edge.to.property, 'portId');
  }
  const usageTypes = graph.nodes
    .filter((node) => node.class === 'PortListElementEntity')
    .map((node) => node.properties.usageType)
    .sort();
  assert.deepEqual(usageTypes, [1, 1, 2, 2]);
});
