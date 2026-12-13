// ODS Demo 3, Stage 1: discover, verify, and query a priora public snapshot.
//
// Pipeline: recorded snapshot catalog -> search or exact id lookup (no
// guesswork) -> verify manifest.json and every table file's SHA-256 digest ->
// invoke real `priora query` -> return catalog metadata, verification
// metadata, and the unchanged `priora query` JSON result.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..', '..');
export const SNAPSHOT_CATALOG_PATH = join(REPO_ROOT, 'ods/demo3/fixtures/catalog.json');
const REQUIRED_TABLES = ['nodes.parquet', 'edges.parquet', 'conflicts.parquet'];
const SHA256_RE = /^[0-9a-f]{64}$/;

/** The snapshot catalog search found zero or ambiguous matches. */
export class NotFoundError extends Error {}
/** The manifest.json file is missing, malformed, or missing required tables. */
export class ManifestError extends Error {}
/** A manifest or table file failed SHA-256 verification. */
export class DigestError extends Error {}

/** @param {Uint8Array | string} bytes */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function repoPath(path) {
  return isAbsolute(path) ? path : join(REPO_ROOT, path);
}

/**
 * Load and validate the recorded Demo 3 snapshot catalog.
 *
 * @param {string} [path]
 */
export function loadSnapshotCatalog(path = SNAPSHOT_CATALOG_PATH) {
  const catalog = JSON.parse(readFileSync(path, 'utf8'));
  if (catalog?.format !== 'ods-demo3-snapshot-catalog-v1' || !Array.isArray(catalog.snapshots)) {
    throw new Error(`catalog ${path} is not an ods-demo3-snapshot-catalog-v1 document`);
  }
  return catalog;
}

/**
 * Search the snapshot catalog by id, robot, title, or keyword (case-insensitive).
 * Never guesses: 0 or >1 matches throw NotFoundError.
 *
 * @param {string} query
 * @param {{ catalog?: object, catalogPath?: string }} [options]
 */
export function searchSnapshotCatalog(query, options = {}) {
  if (typeof query !== 'string' || query.trim() === '') {
    throw new NotFoundError('not found: search query must be a non-empty string');
  }
  const catalog = options.catalog ?? loadSnapshotCatalog(options.catalogPath);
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
    throw new NotFoundError(`not found: no snapshot matching "${query}" in catalog`);
  }
  if (matches.length > 1) {
    const ids = matches.map((entry) => entry.id).join(', ');
    throw new NotFoundError(`not found: "${query}" is ambiguous (${ids}); specify --snapshot`);
  }
  return matches[0];
}

/**
 * Resolve one snapshot entry by exact id.
 *
 * @param {string} snapshotId
 * @param {{ catalog?: object, catalogPath?: string }} [options]
 */
export function resolveSnapshotById(snapshotId, options = {}) {
  if (typeof snapshotId !== 'string' || snapshotId.trim() === '') {
    throw new NotFoundError('not found: snapshot id must be a non-empty string');
  }
  const catalog = options.catalog ?? loadSnapshotCatalog(options.catalogPath);
  const matches = catalog.snapshots.filter((entry) => entry.id === snapshotId);
  if (matches.length === 0) {
    throw new NotFoundError(`not found: no snapshot with id "${snapshotId}" in catalog`);
  }
  if (matches.length > 1) {
    throw new NotFoundError(`not found: snapshot id "${snapshotId}" appears ${matches.length} times`);
  }
  return matches[0];
}

function resolveInsideDir(dir, fileName) {
  if (typeof fileName !== 'string' || fileName === '' || fileName.includes('/') || fileName.includes('\\')) {
    throw new ManifestError(`invalid file name in manifest: ${String(fileName)}`);
  }
  const target = resolve(dir, fileName);
  const rel = relative(dir, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new ManifestError(`manifest file escapes snapshot directory: ${fileName}`);
  }
  return target;
}

/**
 * Verify manifest.json and every listed file's SHA-256 digest before querying.
 *
 * @param {object} entry Catalog entry.
 */
export function verifySnapshotDirectory(entry) {
  const snapshotMeta = entry?.snapshot;
  if (!snapshotMeta || typeof snapshotMeta.dir !== 'string' || typeof snapshotMeta.manifest !== 'string') {
    throw new ManifestError(`snapshot ${entry?.id ?? '<unknown>'} has no snapshot dir/manifest metadata`);
  }
  if (!SHA256_RE.test(snapshotMeta.manifestSha256 ?? '')) {
    throw new ManifestError(`snapshot ${entry.id} has no valid manifestSha256 in catalog`);
  }

  const snapshotDir = resolve(repoPath(snapshotMeta.dir));
  const manifestPath = resolve(repoPath(snapshotMeta.manifest));
  if (!existsSync(snapshotDir)) {
    throw new ManifestError(`snapshot directory does not exist: ${snapshotMeta.dir}`);
  }
  if (!existsSync(manifestPath)) {
    throw new ManifestError(`manifest.json does not exist: ${snapshotMeta.manifest}`);
  }

  const manifestBytes = readFileSync(manifestPath);
  const actualManifestSha = sha256(manifestBytes);
  if (actualManifestSha !== snapshotMeta.manifestSha256) {
    throw new DigestError(
      `digest mismatch: manifest.json is sha256 ${actualManifestSha}, catalog records ${snapshotMeta.manifestSha256}`,
    );
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch (error) {
    throw new ManifestError(`manifest.json is not valid JSON: ${error.message}`);
  }

  if (manifest?.format !== 'priora-snapshot') {
    throw new ManifestError(`manifest.json format must be "priora-snapshot", got ${String(manifest?.format)}`);
  }
  if (manifest?.data_format_major !== '1') {
    throw new ManifestError(`manifest.json data_format_major must be "1", got ${String(manifest?.data_format_major)}`);
  }
  if (!manifest?.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new ManifestError('manifest.json has no files map');
  }

  for (const required of REQUIRED_TABLES) {
    if (!Object.hasOwn(manifest.files, required)) {
      throw new ManifestError(`manifest.json is missing required table ${required}`);
    }
  }

  const verifiedFiles = {};
  for (const [fileName, meta] of Object.entries(manifest.files)) {
    if (!SHA256_RE.test(meta?.sha256 ?? '')) {
      throw new ManifestError(`manifest.json entry for ${fileName} has no valid sha256`);
    }
    const filePath = resolveInsideDir(snapshotDir, fileName);
    if (!existsSync(filePath)) {
      throw new ManifestError(`snapshot file missing: ${fileName}`);
    }
    const bytes = readFileSync(filePath);
    const actualSha = sha256(bytes);
    if (actualSha !== meta.sha256) {
      throw new DigestError(
        `digest mismatch: ${fileName} is sha256 ${actualSha}, manifest.json records ${meta.sha256}`,
      );
    }
    verifiedFiles[fileName] = {
      path: fileName,
      sha256: actualSha,
      rows: meta.rows ?? null,
    };
  }

  return {
    snapshotId: manifest.snapshot_id ?? entry.id,
    format: manifest.format,
    dataFormatMajor: manifest.data_format_major,
    schemaVersion: manifest.schema_version ?? null,
    minPrioraVersion: manifest.min_priora_version ?? null,
    snapshotDir,
    manifestPath,
    manifestSha256: actualManifestSha,
    files: verifiedFiles,
  };
}

/**
 * Run `priora query <SNAPSHOT_DIR> <INTENT.json>` and return parsed JSON rows.
 *
 * @param {string} snapshotDir
 * @param {string} intentPath
 * @param {{ prioraBin?: string }} [options]
 */
export function runPrioraQuery(snapshotDir, intentPath, options = {}) {
  const bin = options.prioraBin ?? process.env.PRIORA_BIN ?? 'priora';
  const stdout = execFileSync(bin, ['query', snapshotDir, intentPath], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(stdout);
}

/**
 * End-to-end Demo 3 Stage 1 run: catalog lookup -> verify manifest & files -> priora query.
 *
 * @param {{ query?: string, snapshotId?: string, catalog?: object, catalogPath?: string, intentPath?: string, prioraBin?: string }} options
 */
export function runDemo3(options = {}) {
  const entry = options.snapshotId
    ? resolveSnapshotById(options.snapshotId, { catalog: options.catalog, catalogPath: options.catalogPath })
    : searchSnapshotCatalog(options.query ?? '', { catalog: options.catalog, catalogPath: options.catalogPath });

  const verification = verifySnapshotDirectory(entry);

  const intentRelOrAbs = options.intentPath ?? entry.defaultIntent;
  if (typeof intentRelOrAbs !== 'string' || intentRelOrAbs === '') {
    throw new Error(`snapshot ${entry.id} has no defaultIntent and --intent was not provided`);
  }
  const intentPath = resolve(repoPath(intentRelOrAbs));
  if (!existsSync(intentPath)) {
    throw new Error(`intent file does not exist: ${intentRelOrAbs}`);
  }

  const queryResult = runPrioraQuery(verification.snapshotDir, intentPath, {
    prioraBin: options.prioraBin,
  });

  return {
    catalogEntry: {
      id: entry.id,
      title: entry.title,
      robot: entry.robot,
      publisher: entry.publisher,
      license: entry.license,
      retrievedAt: entry.retrievedAt,
      snapshot: entry.snapshot,
    },
    verification: {
      snapshotId: verification.snapshotId,
      format: verification.format,
      dataFormatMajor: verification.dataFormatMajor,
      schemaVersion: verification.schemaVersion,
      minPrioraVersion: verification.minPrioraVersion,
      manifestSha256: verification.manifestSha256,
      files: verification.files,
    },
    intentPath: intentRelOrAbs,
    queryResult,
  };
}
