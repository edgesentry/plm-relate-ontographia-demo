// Browser- and Node-testable runner for Demo 3 (Priora public snapshot):
// Catalog search, live pointer manifest parsing, Web Crypto SHA-256 verification
// of manifest.json and .parquet snapshot files, and local Parquet querying.

import { parquetReadObjects } from 'hyparquet';
import { sha256Hex } from '../farmbot/seed-digest.mjs';

const TEXT_DECODER = new TextDecoder();
const REQUIRED_TABLES = ['nodes.parquet', 'edges.parquet', 'conflicts.parquet'];
const SHA256_RE = /^[0-9a-f]{64}$/;

export const DEFAULT_LIVE_POINTER_URL = 'https://snapshots.edgesentry.io/v1/latest/manifest.json';

function isSafeRelativePath(path) {
  if (typeof path !== 'string' || path.trim() === '') return false;
  if (path.startsWith('/') || path.includes('\\') || path.includes('://')) return false;
  const segments = path.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return false;
  return segments.every((segment) => segment !== '.' && segment !== '..');
}

function isSafeFileName(fileName) {
  return (
    typeof fileName === 'string' &&
    fileName.length > 0 &&
    !fileName.includes('/') &&
    !fileName.includes('\\') &&
    fileName !== '.' &&
    fileName !== '..'
  );
}

/**
 * Search a Demo 3 snapshot catalog by id, robot, title, or keyword.
 * Never guesses: 0 or >1 matches return `{ ok: false, reason }`.
 *
 * @param {any} catalog
 * @param {string} query
 */
export function searchCatalogBrowser(catalog, query) {
  if (!catalog || catalog.format !== 'ods-demo3-snapshot-catalog-v1' || !Array.isArray(catalog.snapshots)) {
    return { ok: false, reason: 'Catalog is not a valid ods-demo3-snapshot-catalog-v1 document.' };
  }
  if (typeof query !== 'string' || query.trim() === '') {
    return { ok: false, reason: 'Not found: search query must be non-empty.' };
  }
  const needle = query.trim().toLowerCase();
  const matches = catalog.snapshots.filter((entry) => {
    const fields = [
      entry.id,
      entry.robot,
      entry.title,
      ...(Array.isArray(entry.keywords) ? entry.keywords : []),
    ];
    return fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
  });

  if (matches.length === 0) {
    return { ok: false, reason: `Not found: no snapshot matching "${query}" in catalog.` };
  }
  if (matches.length > 1) {
    const ids = matches.map((entry) => entry.id).join(', ');
    return { ok: false, reason: `Not found: "${query}" is ambiguous (${ids}).` };
  }
  return { ok: true, entry: matches[0] };
}

/**
 * Parse and validate a `priora-snapshot-pointer` manifest (e.g. from
 * `https://snapshots.edgesentry.io/v1/latest/manifest.json`).
 *
 * @param {Uint8Array | string | Record<string, any>} input
 */
export function parsePointerManifest(input) {
  let pointer = input;
  if (input instanceof Uint8Array) {
    try {
      pointer = JSON.parse(TEXT_DECODER.decode(input));
    } catch (error) {
      return {
        ok: false,
        stage: 'pointer-error',
        message: `Pointer manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  } else if (typeof input === 'string') {
    try {
      pointer = JSON.parse(input);
    } catch (error) {
      return {
        ok: false,
        stage: 'pointer-error',
        message: `Pointer manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  if (!pointer || typeof pointer !== 'object' || Array.isArray(pointer)) {
    return { ok: false, stage: 'pointer-error', message: 'Pointer manifest must be a JSON object.' };
  }
  if (pointer.format !== 'priora-snapshot-pointer' || pointer.data_format_major !== '1') {
    return {
      ok: false,
      stage: 'pointer-error',
      message: `Unsupported pointer format (${String(pointer.format)} v${String(pointer.data_format_major)}).`,
    };
  }
  if (typeof pointer.snapshot_id !== 'string' || pointer.snapshot_id.trim() === '') {
    return { ok: false, stage: 'pointer-error', message: 'Pointer manifest is missing snapshot_id.' };
  }
  if (!isSafeRelativePath(pointer.snapshot_path)) {
    return {
      ok: false,
      stage: 'pointer-error',
      message: `Pointer manifest has invalid snapshot_path: ${String(pointer.snapshot_path)}`,
    };
  }
  if (!pointer.files || typeof pointer.files !== 'object' || Array.isArray(pointer.files)) {
    return { ok: false, stage: 'pointer-error', message: 'Pointer manifest has no files map.' };
  }
  for (const required of ['manifest.json', ...REQUIRED_TABLES]) {
    if (!Object.hasOwn(pointer.files, required)) {
      return {
        ok: false,
        stage: 'pointer-error',
        message: `Pointer manifest is missing required file entry ${required}.`,
      };
    }
  }
  for (const [fileName, meta] of Object.entries(pointer.files)) {
    if (!isSafeFileName(fileName)) {
      return {
        ok: false,
        stage: 'pointer-error',
        message: `Pointer manifest has unsafe file name: ${fileName}`,
      };
    }
    if (!SHA256_RE.test(meta?.sha256 ?? '')) {
      return {
        ok: false,
        stage: 'pointer-error',
        message: `Pointer manifest entry for ${fileName} has no valid sha256.`,
      };
    }
  }

  return { ok: true, pointer };
}

/**
 * Resolve `v1/<snapshot_path>/` from the pointer manifest URL, enforcing
 * same-origin resolution so a pointer cannot redirect fetches to another host.
 *
 * @param {string} pointerUrl
 * @param {string} snapshotPath
 */
export function resolveSnapshotBaseUrl(pointerUrl, snapshotPath) {
  if (!isSafeRelativePath(snapshotPath)) {
    throw new Error(`Invalid snapshot_path: ${String(snapshotPath)}`);
  }
  const pointer = new URL(pointerUrl);
  const normalizedPath = snapshotPath.replace(/\/+$/, '');
  const resolved = new URL(`../${normalizedPath}/`, pointer);
  if (resolved.origin !== pointer.origin) {
    throw new Error(`Snapshot URL origin mismatch: ${resolved.origin} !== ${pointer.origin}`);
  }
  return resolved.href;
}

function inferRobotFromSnapshotId(snapshotId) {
  if (/^so-?101(?:$|[-_])/i.test(snapshotId)) return 'SO-101';
  return snapshotId;
}

/**
 * Build a live Demo 3 catalog object from a validated pointer manifest.
 *
 * @param {Record<string, any>} pointer
 * @param {{ pointerUrl?: string, retrievedAt?: string }} [options]
 */
export function buildLiveCatalogFromPointer(pointer, options = {}) {
  const pointerUrl = options.pointerUrl ?? DEFAULT_LIVE_POINTER_URL;
  const retrievedAt = options.retrievedAt ?? new Date().toISOString();
  const baseUrl = resolveSnapshotBaseUrl(pointerUrl, pointer.snapshot_path);
  const robot =
    typeof pointer.robot === 'string' && pointer.robot.trim() !== ''
      ? pointer.robot.trim()
      : inferRobotFromSnapshotId(pointer.snapshot_id);
  const compactRobot = robot.toLowerCase().replace(/-/g, '');
  const keywords = Array.from(
    new Set([
      robot.toLowerCase(),
      compactRobot,
      'robot',
      'datasets',
      pointer.snapshot_id.toLowerCase(),
    ]),
  );
  const publisher =
    pointer.publisher && typeof pointer.publisher === 'object' && pointer.publisher.name
      ? pointer.publisher
      : { id: 'edgesentry-priora', name: 'EdgeSentry (snapshots.edgesentry.io)' };
  const license =
    typeof pointer.license === 'string' && pointer.license.trim() !== ''
      ? pointer.license.trim()
      : 'Apache-2.0';

  return {
    format: 'ods-demo3-snapshot-catalog-v1',
    description: 'Live catalog entry derived from priora-snapshot-pointer manifest.',
    snapshots: [
      {
        id: pointer.snapshot_id,
        title:
          typeof pointer.title === 'string' && pointer.title.trim() !== ''
            ? pointer.title.trim()
            : `${robot} public robot metadata snapshot (live)`,
        robot,
        keywords,
        publisher,
        license,
        retrievedAt,
        source: 'live',
        pointerUrl,
        snapshot: {
          dir: pointer.snapshot_path,
          manifest: `${baseUrl}manifest.json`,
          manifestSha256: pointer.files['manifest.json'].sha256,
          baseUrl,
        },
      },
    ],
  };
}

/**
 * Verify manifest.json and every Parquet file listed in manifest.files using
 * Web Crypto (`crypto.subtle.digest('SHA-256', ...)`).
 *
 * When `tamperFile` matches a file name (e.g. `'nodes.parquet'`), the runner
 * copies that file's bytes in memory and flips byte 0 (`^= 0xff`) before
 * hashing, demonstrating real SHA-256 mismatch rejection before results appear.
 *
 * @param {{
 *   entry: any,
 *   manifestBytes: Uint8Array,
 *   fetchFileBytes: (fileName: string) => Promise<Uint8Array>,
 *   tamperFile?: string | null,
 *   expectedFiles?: Record<string, { sha256: string }> | null,
 *   expectedSnapshotId?: string | null,
 *   collectBuffers?: boolean,
 * }} options
 */
export async function verifySnapshotBrowser(options) {
  const {
    entry,
    manifestBytes,
    fetchFileBytes,
    tamperFile = null,
    expectedFiles = null,
    expectedSnapshotId = null,
    collectBuffers = false,
  } = options;
  const expectedManifestSha = entry?.snapshot?.manifestSha256 ?? '';
  if (!SHA256_RE.test(expectedManifestSha)) {
    return {
      ok: false,
      stage: 'manifest-error',
      message: `Catalog entry ${entry?.id ?? '<unknown>'} has no valid manifestSha256.`,
    };
  }

  const actualManifestSha = await sha256Hex(manifestBytes);
  if (actualManifestSha !== expectedManifestSha) {
    return {
      ok: false,
      stage: 'digest-mismatch',
      fileName: 'manifest.json',
      expected: expectedManifestSha,
      actual: actualManifestSha,
      message: `Digest mismatch for manifest.json: actual ${actualManifestSha}, catalog records ${expectedManifestSha}.`,
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(TEXT_DECODER.decode(manifestBytes));
  } catch (error) {
    return {
      ok: false,
      stage: 'manifest-error',
      message: `manifest.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (manifest?.format !== 'priora-snapshot' || manifest?.data_format_major !== '1') {
    return {
      ok: false,
      stage: 'manifest-error',
      message: `Unsupported manifest format (${String(manifest?.format)} v${String(manifest?.data_format_major)}).`,
    };
  }
  if (expectedSnapshotId && manifest.snapshot_id !== expectedSnapshotId) {
    return {
      ok: false,
      stage: 'manifest-error',
      message: `Snapshot ID mismatch: manifest.json declares ${String(manifest.snapshot_id)}, pointer expects ${expectedSnapshotId}.`,
    };
  }
  if (!manifest?.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    return { ok: false, stage: 'manifest-error', message: 'manifest.json has no files map.' };
  }
  for (const required of REQUIRED_TABLES) {
    if (!Object.hasOwn(manifest.files, required)) {
      return {
        ok: false,
        stage: 'manifest-error',
        message: `manifest.json is missing required table ${required}.`,
      };
    }
  }

  if (expectedFiles && typeof expectedFiles === 'object') {
    for (const [fileName, ptrMeta] of Object.entries(expectedFiles)) {
      if (fileName === 'manifest.json') continue;
      if (!Object.hasOwn(manifest.files, fileName)) {
        return {
          ok: false,
          stage: 'manifest-error',
          message: `manifest.json is missing file ${fileName} listed in pointer manifest.`,
        };
      }
      if (manifest.files[fileName]?.sha256 !== ptrMeta?.sha256) {
        return {
          ok: false,
          stage: 'manifest-error',
          message: `Pointer manifest and snapshot manifest.json disagree on SHA-256 for ${fileName}.`,
        };
      }
    }
  }

  const verifiedFiles = {};
  const verifiedBuffers = collectBuffers ? {} : null;
  for (const [fileName, meta] of Object.entries(manifest.files)) {
    if (!isSafeFileName(fileName)) {
      return {
        ok: false,
        stage: 'manifest-error',
        message: `manifest.json entry has unsafe file name: ${fileName}.`,
      };
    }
    if (!SHA256_RE.test(meta?.sha256 ?? '')) {
      return {
        ok: false,
        stage: 'manifest-error',
        message: `manifest.json entry for ${fileName} has no valid sha256.`,
      };
    }
    const rawBytes = await fetchFileBytes(fileName);
    const bytes = new Uint8Array(rawBytes);
    const tampered = tamperFile === fileName;
    if (tampered && bytes.length > 0) {
      bytes[0] ^= 0xff;
    }
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== meta.sha256) {
      return {
        ok: false,
        stage: 'digest-mismatch',
        fileName,
        tampered,
        expected: meta.sha256,
        actual: actualSha,
        message: `Digest mismatch for ${fileName}: actual ${actualSha}, manifest.json records ${meta.sha256}.`,
      };
    }
    verifiedFiles[fileName] = {
      path: fileName,
      bytes: bytes.byteLength,
      rows: meta.rows ?? null,
      sha256: actualSha,
    };
    if (verifiedBuffers) {
      verifiedBuffers[fileName] = bytes;
    }
  }

  return {
    ok: true,
    snapshotId: manifest.snapshot_id ?? entry.id,
    format: manifest.format,
    dataFormatMajor: manifest.data_format_major,
    schemaVersion: manifest.schema_version ?? null,
    minPrioraVersion: manifest.min_priora_version ?? null,
    manifestSha256: actualManifestSha,
    files: verifiedFiles,
    ...(verifiedBuffers ? { buffers: verifiedBuffers } : {}),
  };
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export function groupConflicts(conflictRows) {
  const byKey = new Map();
  for (const row of conflictRows) {
    const id = row.conflict_id;
    if (typeof id !== 'string' || id === '') continue;
    const subject = typeof row.subject === 'string' ? row.subject : '';
    const key = JSON.stringify([id, subject]);
    let group = byKey.get(key);
    if (!group) {
      group = {
        id,
        subject,
        status: typeof row.status === 'string' ? row.status : 'unresolved',
        claims: [],
      };
      byKey.set(key, group);
    }
    if (typeof row.claim_source_url === 'string' && row.claim_source_url !== '') {
      group.claims.push({ sourceUrl: row.claim_source_url });
    }
  }
  return Array.from(byKey.values());
}

function findDisputedNodeId(nodes, group) {
  const claimUrls = new Set(group.claims.map((c) => c.sourceUrl));
  const matched = nodes.filter((node) =>
    Object.entries(node).some(
      ([key, value]) =>
        key.endsWith('_url') && typeof value === 'string' && claimUrls.has(value),
    ),
  );
  if (matched.length === 1 && typeof matched[0].id === 'string') {
    return matched[0].id;
  }
  return null;
}

/**
 * Query decoded snapshot tables (`nodes`, `edges`, `conflicts`) locally.
 *
 * Mirrors `ods/demo3/fixtures/intents/so101-datasets.json`: finds Dataset nodes
 * linked via outgoing `uses` edges to `robotId`, returning evidence URLs
 * (`asserting_source`), SPDX-normalized `license`, and `unresolved_conflict_ids`.
 *
 * @param {{
 *   nodes: Array<Record<string, any>>,
 *   edges: Array<Record<string, any>>,
 *   conflicts: Array<Record<string, any>>,
 *   robotId: string,
 * }} options
 */
export function querySnapshotTables({ nodes, edges, conflicts, robotId }) {
  const groups = groupConflicts(conflicts);
  const unresolvedByNodeId = new Map();
  let unresolvedCount = 0;
  let resolvedCount = 0;
  for (const group of groups) {
    if (group.status === 'unresolved') {
      unresolvedCount += 1;
      const nodeId = findDisputedNodeId(nodes, group);
      if (nodeId) {
        const list = unresolvedByNodeId.get(nodeId) ?? [];
        if (!list.includes(group.id)) list.push(group.id);
        unresolvedByNodeId.set(nodeId, list);
      }
    } else {
      resolvedCount += 1;
    }
  }
  for (const list of unresolvedByNodeId.values()) {
    list.sort();
  }

  const robotExists = nodes.some((node) => node.kind === 'Robot' && node.id === robotId);
  const datasetById = new Map(
    nodes
      .filter((node) => node.kind === 'Dataset' && typeof node.id === 'string')
      .map((node) => [node.id, node]),
  );

  const rows = [];
  if (robotExists) {
    for (const edge of edges) {
      if (edge.relation !== 'uses' || edge.to !== robotId) continue;
      const dataset = datasetById.get(edge.from);
      if (!dataset) continue;
      rows.push({
        id: dataset.id,
        label: dataset.label ?? dataset.id,
        license: dataset.license ?? 'NOASSERTION',
        asserting_source: edge.asserting_source ?? '',
        unresolved_conflict_ids: unresolvedByNodeId.get(dataset.id) ?? [],
      });
    }
  }

  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    rows,
    totalNodes: nodes.length,
    totalEdges: edges.length,
    conflictsSummary: {
      totalGroups: groups.length,
      unresolvedCount,
      resolvedCount,
    },
  };
}

/**
 * Query verified in-memory Parquet buffers (`nodes.parquet`, `edges.parquet`,
 * `conflicts.parquet`) locally using `hyparquet`.
 *
 * @param {{
 *   verifiedBuffers: Record<string, Uint8Array>,
 *   robotId: string,
 * }} options
 */
export async function queryVerifiedSnapshotBrowser({ verifiedBuffers, robotId }) {
  for (const required of REQUIRED_TABLES) {
    if (!(verifiedBuffers?.[required] instanceof Uint8Array)) {
      throw new Error(`Verified buffer missing required table ${required}.`);
    }
  }

  const [nodes, edges, conflicts] = await Promise.all([
    parquetReadObjects({ file: toArrayBuffer(verifiedBuffers['nodes.parquet']) }),
    parquetReadObjects({ file: toArrayBuffer(verifiedBuffers['edges.parquet']) }),
    parquetReadObjects({ file: toArrayBuffer(verifiedBuffers['conflicts.parquet']) }),
  ]);

  return querySnapshotTables({ nodes, edges, conflicts, robotId });
}

/**
 * End-to-end Demo 3 Stage 2 live pipeline:
 * fetch pointer manifest -> validate pointer -> build catalog & search ->
 * fetch snapshot manifest & Parquet files -> Web Crypto SHA-256 verify all ->
 * query verified Parquet buffers locally.
 *
 * @param {{
 *   query: string,
 *   pointerUrl?: string,
 *   fetchBytes: (url: string) => Promise<Uint8Array>,
 *   tamperFile?: string | null,
 *   now?: () => string,
 * }} options
 */
export async function runDemo3LiveBrowser(options) {
  const {
    query,
    pointerUrl = DEFAULT_LIVE_POINTER_URL,
    fetchBytes,
    tamperFile = null,
    now = () => new Date().toISOString(),
  } = options;

  const pointerBytes = await fetchBytes(pointerUrl);
  const parsed = parsePointerManifest(pointerBytes);
  if (!parsed.ok) {
    return {
      ok: false,
      stage: parsed.stage,
      message: parsed.message,
    };
  }

  const retrievedAt = now();
  const catalog = buildLiveCatalogFromPointer(parsed.pointer, { pointerUrl, retrievedAt });
  const search = searchCatalogBrowser(catalog, query);
  if (!search.ok) {
    return {
      ok: false,
      stage: 'not-found',
      reason: search.reason,
      pointer: parsed.pointer,
      retrievedAt,
    };
  }

  const entry = search.entry;
  const baseUrl = entry.snapshot.baseUrl;
  const manifestBytes = await fetchBytes(`${baseUrl}manifest.json`);
  const verification = await verifySnapshotBrowser({
    entry,
    manifestBytes,
    fetchFileBytes: (fileName) => fetchBytes(`${baseUrl}${fileName}`),
    tamperFile,
    expectedFiles: parsed.pointer.files,
    expectedSnapshotId: parsed.pointer.snapshot_id,
    collectBuffers: true,
  });

  if (!verification.ok) {
    return {
      ok: false,
      stage: verification.stage,
      entry,
      pointer: parsed.pointer,
      verification,
    };
  }

  const queryOut = await queryVerifiedSnapshotBrowser({
    verifiedBuffers: verification.buffers,
    robotId: entry.robot,
  });

  const { buffers: _discardBuffers, ...publicVerification } = verification;

  return {
    ok: true,
    entry,
    pointer: parsed.pointer,
    verification: publicVerification,
    queryResult: queryOut.rows,
    stats: {
      totalNodes: queryOut.totalNodes,
      totalEdges: queryOut.totalEdges,
      conflictsSummary: queryOut.conflictsSummary,
    },
  };
}
