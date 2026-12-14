#!/usr/bin/env node
// Deterministically (re)build the UASL sample graph for the /ods/ demo.
//
// The graph is synthetic data written for this repository: it uses only the
// classes, properties and relationships the pinned UASL Aspect Model
// declares (UaslReservationListItemEntity -[portListElements]->
// PortListElementEntity). Object keys are serialized in sorted order and the
// output is byte-stable, so regenerating the committed files is a no-op.
// The .sha256 sidecar is written next to the graph and verified by the demo
// runtime before loading.
//
// Usage:
//   node ods/scripts/build-sample-graph.mjs [--out <directory>]
//
// The default output directory is ods/graph.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(HERE, '..', 'graph');
const GRAPH_FORMAT = 'ods-uasl-sample-graph-v1';
const GRAPH_NAME = 'uasl-sample.graph.json';

// usageType: 1=Takeoff, 2=Landing (per the UASL UsageTypeEnum).
const sampleGraph = {
  format: GRAPH_FORMAT,
  note:
    'Synthetic sample graph written for this repository, not real UASL service ' +
    'data. Its nodes, properties and relationships follow only what the pinned ' +
    'UASL Aspect Model (ods/fixtures/sdk-for-semantics/UASL_AspectModel/' +
    'UASL_AspectModel.ttl) declares.',
  nodes: [
    {
      class: 'UaslReservationListItemEntity',
      properties: {
        requestId: '0f9c2b8a-7d21-4b0f-9b6d-9c1a6d2e8a11',
        operatorId: '60c895e5-321a-fe8a-af39-f005f3206efb',
        flightPurpose: 'Cargo delivery',
        status: 'RESERVED',
      },
    },
    {
      class: 'UaslReservationListItemEntity',
      properties: {
        requestId: '2fd0a1c3-85b4-4e92-b1d6-9e3f7c8a5b23',
        operatorId: '60c895e5-321a-fe8a-af39-f005f3206efb',
        flightPurpose: 'Aerial inspection',
        status: 'PENDING',
      },
    },
    {
      class: 'UaslReservationListItemEntity',
      properties: {
        requestId: '3ab1f2c4-96d5-4a83-8c2e-7f4b9d6a8c35',
        operatorId: '7d1e2f3a-4b5c-6d7e-8f9a-0b1c2d3e4f5a',
        flightPurpose: 'Emergency medical transport',
        status: 'RESERVED',
      },
    },
    {
      class: 'PortListElementEntity',
      properties: {
        portId: '550e8400-e29b-41d4-a716-446655440021',
        reservationId: '99b5ffb2-fe45-4731-b548-cc177be91683',
        name: 'North Heliport',
        usageType: 1,
        amount: 300,
      },
    },
    {
      class: 'PortListElementEntity',
      properties: {
        portId: '550e8400-e29b-41d4-a716-446655440022',
        reservationId: '88a4eec1-ed34-4620-a437-bb266adf8f72',
        name: 'South Heliport',
        usageType: 2,
        amount: 300,
      },
    },
    {
      class: 'PortListElementEntity',
      properties: {
        portId: '550e8400-e29b-41d4-a716-446655440023',
        reservationId: '77c3ddb0-fc23-4519-9326-aa1559ce7e61',
        name: 'East Rooftop Pad',
        usageType: 2,
        amount: 450,
      },
    },
    {
      class: 'PortListElementEntity',
      properties: {
        portId: '550e8400-e29b-41d4-a716-446655440024',
        reservationId: '66b2cca9-fb12-4408-8215-990448bd6f50',
        name: 'West Rooftop Pad',
        usageType: 1,
        amount: 450,
      },
    },
  ],
  edges: [
    {
      type: 'portListElements',
      from: {
        class: 'UaslReservationListItemEntity',
        property: 'requestId',
        value: '0f9c2b8a-7d21-4b0f-9b6d-9c1a6d2e8a11',
      },
      to: {
        class: 'PortListElementEntity',
        property: 'portId',
        value: '550e8400-e29b-41d4-a716-446655440021',
      },
    },
    {
      type: 'portListElements',
      from: {
        class: 'UaslReservationListItemEntity',
        property: 'requestId',
        value: '0f9c2b8a-7d21-4b0f-9b6d-9c1a6d2e8a11',
      },
      to: {
        class: 'PortListElementEntity',
        property: 'portId',
        value: '550e8400-e29b-41d4-a716-446655440022',
      },
    },
    {
      type: 'portListElements',
      from: {
        class: 'UaslReservationListItemEntity',
        property: 'requestId',
        value: '2fd0a1c3-85b4-4e92-b1d6-9e3f7c8a5b23',
      },
      to: {
        class: 'PortListElementEntity',
        property: 'portId',
        value: '550e8400-e29b-41d4-a716-446655440023',
      },
    },
    {
      type: 'portListElements',
      from: {
        class: 'UaslReservationListItemEntity',
        property: 'requestId',
        value: '3ab1f2c4-96d5-4a83-8c2e-7f4b9d6a8c35',
      },
      to: {
        class: 'PortListElementEntity',
        property: 'portId',
        value: '550e8400-e29b-41d4-a716-446655440024',
      },
    },
  ],
};

/**
 * JSON text with every object key sorted recursively, so the committed file
 * is byte-stable across regenerations.
 *
 * @param {unknown} value
 * @returns {string}
 */
function sortedJson(value) {
  const walk = (entry) => {
    if (Array.isArray(entry)) return entry.map(walk);
    if (entry !== null && typeof entry === 'object') {
      return Object.fromEntries(
        Object.keys(entry)
          .sort()
          .map((key) => [key, walk(entry[key])]),
      );
    }
    return entry;
  };
  return `${JSON.stringify(walk(value), null, 2)}\n`;
}

function parseArgs(argv) {
  let out = DEFAULT_OUT;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--out') {
      index += 1;
      if (index >= argv.length || argv[index] === '') {
        throw new Error('--out requires a directory');
      }
      out = resolve(argv[index]);
    } else {
      throw new Error(`unknown argument: ${argv[index]}`);
    }
  }
  return out;
}

const outDir = parseArgs(process.argv.slice(2));
const graphText = sortedJson(sampleGraph);
const graphSha256 = createHash('sha256').update(graphText).digest('hex');

mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, GRAPH_NAME), graphText);
writeFileSync(
  resolve(outDir, `${GRAPH_NAME}.sha256`),
  `${GRAPH_FORMAT} sha256:${graphSha256}\n`,
);
console.log(`wrote ${resolve(outDir, GRAPH_NAME)} (sha256 ${graphSha256})`);
console.log(`wrote ${resolve(outDir, `${GRAPH_NAME}.sha256`)}`);
