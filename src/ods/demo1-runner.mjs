// Browser- and Node-testable runner for ODS Demo 1:
// SAMM Aspect Model -> Ontographia WASM Intent compile -> optional Relate WASM execute.

import { sha256Hex } from '../farmbot/seed-digest.mjs';

const TEXT_ENCODER = new TextEncoder();

/**
 * @template T
 * @param {T[]} entries
 * @param {(entry: T) => string} keyOf
 * @returns {Array<[string, T[]]>}
 */
function groupBy(entries, keyOf) {
  const groups = new Map();
  for (const entry of entries) {
    const key = keyOf(entry);
    let group = groups.get(key);
    if (!group) {
      group = [];
      groups.set(key, group);
    }
    group.push(entry);
  }
  return [...groups];
}

/** @param {unknown} value */
function toJs(value) {
  if (typeof value === 'bigint') return Number(value);
  if (Array.isArray(value)) return value.map(toJs);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, toJs(entry)]),
    );
  }
  return value;
}

/** @param {Record<string, unknown>} row */
function canonicalRow(row) {
  return Object.fromEntries(
    Object.keys(row)
      .sort()
      .map((key) => [key, toJs(row[key])]),
  );
}

/**
 * Populate a fresh `:memory:` Relate database with the Demo 1 sample graph.
 *
 * @param {any} db
 * @param {(db: any, query: string, params: Record<string, unknown> | null) => any} executeWire
 * @param {{ nodes: Array<{ class: string, properties: Record<string, unknown> }>,
 *   edges: Array<{ type: string, from: { class: string, property: string, value: unknown },
 *   to: { class: string, property: string, value: unknown } }> }} graph
 */
export function loadDemo1SampleGraph(db, executeWire, graph) {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges)) {
    throw new Error('sample graph must have nodes and edges arrays');
  }
  const run = (query, params) => {
    const envelope = executeWire(db, query, params);
    if (envelope.error) throw new Error(`sample graph load failed: ${envelope.error}`);
  };
  for (const [className, nodes] of groupBy(graph.nodes, (node) => node.class)) {
    run(`UNWIND $rows AS row CREATE (n:${className}) SET n += row`, {
      rows: nodes.map((node) => node.properties),
    });
  }
  const edgeKey = (edge) =>
    `${edge.type}|${edge.from.class}|${edge.from.property}|${edge.to.class}|${edge.to.property}`;
  for (const [, edges] of groupBy(graph.edges, edgeKey)) {
    const first = edges[0];
    run(
      'UNWIND $rows AS row ' +
        `MATCH (a:${first.from.class} {${first.from.property}: row.from}), ` +
        `(b:${first.to.class} {${first.to.property}: row.to}) ` +
        `CREATE (a)-[:${first.type}]->(b)`,
      { rows: edges.map((edge) => ({ from: edge.from.value, to: edge.to.value })) },
    );
  }
}

/**
 * Verify the sample graph bytes against the sidecar digest text.
 *
 * @param {Uint8Array} bytes
 * @param {string} sidecarText
 * @returns {Promise<{ graph: any, sha256: string }>}
 */
export async function verifySampleGraphBytes(bytes, sidecarText) {
  const match = /sha256:([0-9a-f]{64})/.exec(sidecarText ?? '');
  if (!match) {
    throw new Error('sample graph digest sidecar is malformed');
  }
  const expected = match[1];
  const actual = await sha256Hex(bytes);
  if (actual !== expected) {
    throw new Error(`sample graph digest mismatch: sidecar says ${expected}, found ${actual}`);
  }
  return { graph: JSON.parse(new TextDecoder().decode(bytes)), sha256: actual };
}

/**
 * Compile a Demo 1 Intent against a SAMM Aspect Model using Ontographia WASM,
 * and (when compiled and `relate` is provided) execute it on the sample graph.
 * When `sampleGraphBytes` and `relate` are provided, the bytes are verified
 * against `sampleGraphSidecar` before compiling or opening Relate.
 *
 * @param {{
 *   engine: { buildCypher: (ontology: string, intent: object | string, options?: object) => { query: string, params: Record<string, unknown> } },
 *   aspectTtl: string,
 *   aspectHint?: string,
 *   intent: object,
 *   sampleGraphBytes?: Uint8Array,
 *   sampleGraphSidecar?: string,
 *   relate?: { openRelateDb: () => any, executeWire: (db: any, query: string, params: Record<string, unknown> | null) => any },
 * }} options
 */
export async function runDemo1Browser(options) {
  const {
    engine,
    aspectTtl,
    aspectHint = 'UASL_AspectModel.ttl',
    intent,
    sampleGraphBytes = null,
    sampleGraphSidecar = null,
    relate = null,
  } = options;

  let sampleGraph = null;
  let sampleGraphSha256 = null;
  if (sampleGraphBytes && relate) {
    const verified = await verifySampleGraphBytes(sampleGraphBytes, sampleGraphSidecar);
    sampleGraph = verified.graph;
    sampleGraphSha256 = verified.sha256;
  }

  const aspectModelSha256 = await sha256Hex(TEXT_ENCODER.encode(aspectTtl));

  let compiled;
  try {
    compiled = engine.buildCypher(aspectTtl, intent, {
      dialect: 'cypher25',
      ontologyPathHint: aspectHint,
    });
  } catch (error) {
    return {
      status: 'rejected',
      aspectModelSha256,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let columns = [];
  let rows = [];
  if (relate && sampleGraph) {
    const db = relate.openRelateDb();
    try {
      loadDemo1SampleGraph(db, relate.executeWire, sampleGraph);
      const envelope = relate.executeWire(db, compiled.query, compiled.params);
      if (envelope.error) {
        throw new Error(`Relate execution failed: ${envelope.error}`);
      }
      columns = envelope.columns ?? [];
      rows = (envelope.rows ?? [])
        .map(canonicalRow)
        .sort((left, right) => {
          const leftText = JSON.stringify(left);
          const rightText = JSON.stringify(right);
          return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
        });
    } finally {
      if (typeof db.free === 'function') db.free();
    }
  }

  return {
    status: 'ok',
    aspectModelSha256,
    sampleGraphSha256,
    executedCypher: compiled.query,
    params: compiled.params,
    columns,
    rows,
  };
}
