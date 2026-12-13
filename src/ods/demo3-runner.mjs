// Browser- and Node-testable runner for ODS Demo 3:
// Live catalog search + live Web Crypto SHA-256 verification of manifest.json
// and .parquet snapshot files (with reproducible in-memory tamper simulation).

import { sha256Hex } from '../farmbot/seed-digest.mjs';

const TEXT_DECODER = new TextDecoder();
const REQUIRED_TABLES = ['nodes.parquet', 'edges.parquet', 'conflicts.parquet'];
const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * Search the recorded Demo 3 snapshot catalog by id, robot, title, or keyword.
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
 * }} options
 */
export async function verifySnapshotBrowser(options) {
  const { entry, manifestBytes, fetchFileBytes, tamperFile = null } = options;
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

  const verifiedFiles = {};
  for (const [fileName, meta] of Object.entries(manifest.files)) {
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
  };
}
