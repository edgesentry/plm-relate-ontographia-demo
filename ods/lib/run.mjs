// The reusable Stage 1 pipeline behind `ods/scripts/ods-demo.mjs`.
//
// runDemo(...) walks the whole story on recorded fixtures and returns a plain
// object, so the CLI and the tests share one implementation:
//
//   catalog resolve -> Aspect Model load (digest + probe) -> Intent compile
//   (rejection names the unknown term) -> sample graph load (digest) ->
//   Relate WASM execute -> answer rows.
//
// Nothing here touches the network, the FarmBot pages, or the single-seed
// loading path.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAspectModel, loadAspectModelBytes } from './aspect.mjs';
import { loadCatalog, resolveService } from './catalog.mjs';
import { resolveServiceViaDiscovery } from './discovery.mjs';
import { loadRelate, loadVendoredOntographia } from './engine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

/** Catalog location, relative to the repository root. */
export const CATALOG_RELPATH = 'ods/catalog/static-catalog.json';

/** Sample graphs Stage 1 pins per aspect URN, relative to the repository root. */
export const SAMPLE_GRAPHS = {
  'urn:samm:com.uasl.service:1.2.0#UaslService': 'ods/graph/uasl-sample.graph.json',
};

/**
 * Load the sample graph after verifying its .sha256 sidecar.
 *
 * @param {string} graphPath Absolute path to the graph JSON file. The sidecar
 *   is `<graphPath>.sha256`.
 * @returns {{ graph: object, sha256: string, path: string }}
 * @throws {Error} When the sidecar is missing or names a different digest.
 */
export function loadSampleGraph(graphPath) {
  if (!existsSync(graphPath)) {
    throw new Error(`sample graph not found: ${graphPath}`);
  }
  const sidecarPath = `${graphPath}.sha256`;
  if (!existsSync(sidecarPath)) {
    throw new Error(`sample graph digest sidecar not found: ${sidecarPath}`);
  }
  const bytes = readFileSync(graphPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const sidecar = readFileSync(sidecarPath, 'utf8');
  const expected = sidecar.match(/sha256:([0-9a-f]{64})/);
  if (!expected) {
    throw new Error(`sample graph digest sidecar is malformed: ${sidecarPath}`);
  }
  if (expected[1] !== sha256) {
    throw new Error(
      `sample graph digest mismatch for ${graphPath}: sidecar says ${expected[1]}, found ${sha256}`,
    );
  }
  return { graph: JSON.parse(bytes.toString('utf8')), sha256, path: graphPath };
}

/**
 * @template T
 * @param {T[]} entries
 * @param {(entry: T) => string} keyOf
 * @returns {Array<[string, T[]]>} First-seen order.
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

/**
 * Create the sample graph in a fresh Relate database. Nodes are created per
 * class with `UNWIND ... CREATE ... SET`; edges match their endpoints on the
 * class property the graph JSON names, so no synthetic id property is needed.
 *
 * @param {{ execute: (query: string, paramsJson?: string) => string }} db
 *   An open, empty Relate database.
 * @param {{ nodes: Array<{ class: string, properties: Record<string, unknown> }>,
 *   edges: Array<{ type: string, from: { class: string, property: string, value: unknown },
 *   to: { class: string, property: string, value: unknown } }> }} graph
 */
export function createSampleGraph(db, graph) {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges)) {
    throw new Error('sample graph must have nodes and edges arrays');
  }
  const run = (query, params) => {
    const envelope = JSON.parse(db.execute(query, JSON.stringify(params)));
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

/** @param {unknown} value Bigints become numbers so rows survive JSON round-trips. */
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

/** @param {Record<string, unknown>} row Keys sorted, values JSON-safe. */
function canonicalRow(row) {
  return Object.fromEntries(Object.keys(row).sort().map((key) => [key, toJs(row[key])]));
}

/**
 * The full Stage 1 run.
 *
 * @param {{
 *   serviceId: string,
 *   intentPath: string,
 *   root?: string,
 *   graphPath?: string,
 *   discoveryUrl?: string,
 * }} options `intentPath` is repo-relative or absolute. `graphPath` overrides
 *   the per-aspect pinned sample graph (repo-relative or absolute).
 *   `discoveryUrl` switches step 1 to Stage 2: the service is found through
 *   that ODS L4 Discovery Service and the Aspect Model is retrieved through
 *   the registered connection metadata (`ods/lib/discovery.mjs`); every later
 *   step is the same, and `aspectModelPath` is then the retrieved URL.
 * @returns {Promise<object>} One of:
 *   - `{ status: 'ok', serviceId, aspectUrn, aspectModelPath, aspectModelSha256,
 *      classes, intentPath, executedCypher, params, columns, rows, graphPath,
 *      graphSha256 }`
 *   - `{ status: 'unresolved', serviceId, reason }`
 *   - `{ status: 'rejected', serviceId, aspectUrn, aspectModelPath,
 *      aspectModelSha256, intentPath, error }` — nothing was executed.
 * @throws {Error} For operational failures (missing files, digest mismatches,
 *   engine errors) that are not part of the demo's reported outcomes.
 */
export async function runDemo(options) {
  const {
    serviceId,
    intentPath,
    root = REPO_ROOT,
    graphPath = null,
    discoveryUrl = null,
  } = options ?? {};
  if (typeof serviceId !== 'string' || serviceId === '') {
    throw new Error('runDemo requires a serviceId');
  }
  if (typeof intentPath !== 'string' || intentPath === '') {
    throw new Error('runDemo requires an intentPath');
  }

  // 1. Resolve: which Aspect Model declares this service's vocabulary?
  //    Stage 1 reads the recorded static catalog; Stage 2 asks a Discovery
  //    Service and follows the registered connection metadata.
  const resolution = discoveryUrl
    ? await resolveServiceViaDiscovery(discoveryUrl, serviceId)
    : resolveService(loadCatalog(join(root, CATALOG_RELPATH)), serviceId, join(root, 'ods', 'fixtures'));
  if (resolution.status === 'unresolved') {
    return { status: 'unresolved', serviceId, reason: resolution.reason };
  }

  // 2. Aspect Model load, through the vendored SAMM-capable engine.
  const engine = await loadVendoredOntographia(root);
  let aspect;
  if (discoveryUrl) {
    aspect = loadAspectModelBytes(engine, resolution.bytes, {
      path: resolution.aspectModelUrl,
      hint: decodeURIComponent(new URL(resolution.aspectModelUrl).pathname.split('/').pop() ?? ''),
    });
  } else {
    const aspectModelPath = isAbsolute(resolution.aspectModelPath)
      ? resolution.aspectModelPath
      : join(root, resolution.aspectModelPath);
    aspect = loadAspectModel(engine, aspectModelPath);
  }

  const resolvedIntentPath = isAbsolute(intentPath) ? intentPath : join(root, intentPath);
  const intentRelPath = (() => {
    const fromRoot = relative(root, resolvedIntentPath);
    return fromRoot !== '' && !fromRoot.startsWith('..') ? fromRoot.split('\\').join('/') : intentPath;
  })();
  const intent = JSON.parse(readFileSync(resolvedIntentPath, 'utf8'));

  // 3. Intent compile: the validation gate. A rejected Intent stops here and
  //    nothing is executed.
  let compiled;
  try {
    compiled = engine.buildCypher(aspect.text, intent, {
      dialect: 'cypher25',
      ontologyPathHint: aspect.hint,
    });
  } catch (error) {
    return {
      status: 'rejected',
      serviceId,
      aspectUrn: resolution.aspectUrn,
      aspectModelPath: aspect.path,
      aspectModelSha256: aspect.sha256,
      intentPath: intentRelPath,
      error: error.message,
    };
  }

  // 4. Sample graph: pinned per aspect URN, digest verified before loading.
  const pinnedGraphRel = graphPath ?? SAMPLE_GRAPHS[resolution.aspectUrn];
  if (!pinnedGraphRel) {
    throw new Error(
      `Stage 1 pins no sample graph for aspect ${resolution.aspectUrn}; ` +
        'add one under ods/graph/ and register it in ods/lib/run.mjs',
    );
  }
  const pinnedGraphPath = isAbsolute(pinnedGraphRel)
    ? pinnedGraphRel
    : join(root, pinnedGraphRel);
  const sample = loadSampleGraph(pinnedGraphPath);

  // 5. Execute the compiled, parameter-bound Cypher in Relate WASM.
  const RelateDb = await loadRelate(root);
  const db = new RelateDb();
  createSampleGraph(db, sample.graph);
  const envelope = JSON.parse(db.execute(compiled.query, JSON.stringify(compiled.params)));
  if (envelope.error) {
    throw new Error(`Relate execution failed: ${envelope.error}`);
  }
  const rows = (envelope.rows ?? [])
    .map(canonicalRow)
    .sort((left, right) => {
      const leftText = JSON.stringify(left);
      const rightText = JSON.stringify(right);
      return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
    });

  const graphFromRoot = relative(root, sample.path);
  return {
    status: 'ok',
    serviceId,
    aspectUrn: resolution.aspectUrn,
    aspectModelPath: aspect.path,
    aspectModelSha256: aspect.sha256,
    classes: aspect.classes,
    intentPath: intentRelPath,
    executedCypher: compiled.query,
    params: compiled.params,
    columns: envelope.columns ?? [],
    rows,
    graphPath:
      graphFromRoot !== '' && !graphFromRoot.startsWith('..')
        ? graphFromRoot.split('\\').join('/')
        : sample.path,
    graphSha256: sample.sha256,
    ...(discoveryUrl
      ? { discovery: { url: discoveryUrl, instanceUrl: resolution.instanceUrl, apiUrl: resolution.apiUrl } }
      : {}),
  };
}
