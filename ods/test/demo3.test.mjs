import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DigestError,
  ManifestError,
  NotFoundError,
  REPO_ROOT,
  loadSnapshotCatalog,
  searchSnapshotCatalog,
  verifySnapshotDirectory,
  runDemo3,
} from '../demo3/lib/run.mjs';

const CLI_PATH = join(REPO_ROOT, 'ods/demo3/scripts/ods-demo3.mjs');

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function prioraBinEnv() {
  return process.env.PRIORA_BIN || 'priora';
}

test('catalog search finds the SO-101 fixture snapshot entry with publisher, license, and retrievedAt', () => {
  const catalog = loadSnapshotCatalog();
  const entry = searchSnapshotCatalog('SO-101', { catalog });
  assert.equal(entry.id, 'so101-public');
  assert.equal(entry.license, 'Apache-2.0');
  assert.ok(entry.publisher?.name);
  assert.match(entry.retrievedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(entry.snapshot?.dir);
  assert.ok(entry.snapshot?.manifest);
  assert.match(entry.snapshot?.manifestSha256 ?? '', /^[0-9a-f]{64}$/);
});

test('catalog search with no match throws NotFoundError without guessing', () => {
  const catalog = loadSnapshotCatalog();
  assert.throws(
    () => searchSnapshotCatalog('nonexistent-robot-xyz', { catalog }),
    (error) => error instanceof NotFoundError && /not found/i.test(error.message),
  );
});

test('retrieval verifies manifest.json and every parquet file SHA-256 checksum', () => {
  const catalog = loadSnapshotCatalog();
  const entry = searchSnapshotCatalog('SO-101', { catalog });
  const verification = verifySnapshotDirectory(entry);
  assert.equal(verification.format, 'priora-snapshot');
  assert.equal(verification.snapshotId, 'so101-public-fixture');
  assert.match(verification.manifestSha256, /^[0-9a-f]{64}$/);
  for (const required of ['nodes.parquet', 'edges.parquet', 'conflicts.parquet']) {
    assert.ok(verification.files[required], `missing verified file ${required}`);
    assert.match(verification.files[required].sha256, /^[0-9a-f]{64}$/);
  }
});

test('retrieval rejects a tampered parquet file before invoking priora query', () => {
  const temp = makeTempDir('ods-demo3-tamper-');
  try {
    const snapDir = join(temp, 'snapshot');
    cpSync(join(REPO_ROOT, 'ods/demo3/fixtures/snapshots/so101-public'), snapDir, { recursive: true });
    const nodesPath = join(snapDir, 'nodes.parquet');
    const original = readFileSync(nodesPath);
    const corrupted = Buffer.from(original);
    corrupted[0] ^= 0xff;
    writeFileSync(nodesPath, corrupted);

    const catalog = loadSnapshotCatalog();
    const entry = structuredClone(searchSnapshotCatalog('SO-101', { catalog }));
    entry.snapshot.dir = snapDir;
    entry.snapshot.manifest = join(snapDir, 'manifest.json');

    // Use a fake PRIORA_BIN that would fail loudly if invoked, proving verification stops first.
    assert.throws(
      () =>
        runDemo3({
          snapshotId: entry.id,
          catalog: { ...catalog, snapshots: [entry] },
          prioraBin: '/nonexistent/priora-must-not-run',
        }),
      (error) => error instanceof DigestError && /nodes\.parquet/.test(error.message),
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('retrieval rejects a tampered manifest.json before invoking priora query', () => {
  const temp = makeTempDir('ods-demo3-manifest-');
  try {
    const snapDir = join(temp, 'snapshot');
    cpSync(join(REPO_ROOT, 'ods/demo3/fixtures/snapshots/so101-public'), snapDir, { recursive: true });
    const manifestPath = join(snapDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.snapshot_id = 'tampered-id';
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const catalog = loadSnapshotCatalog();
    const entry = structuredClone(searchSnapshotCatalog('SO-101', { catalog }));
    entry.snapshot.dir = snapDir;
    entry.snapshot.manifest = manifestPath;

    assert.throws(
      () =>
        runDemo3({
          snapshotId: entry.id,
          catalog: { ...catalog, snapshots: [entry] },
          prioraBin: '/nonexistent/priora-must-not-run',
        }),
      (error) => error instanceof DigestError && /manifest\.json/.test(error.message),
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('retrieval rejects a manifest missing a required table', () => {
  const temp = makeTempDir('ods-demo3-missing-table-');
  try {
    const snapDir = join(temp, 'snapshot');
    cpSync(join(REPO_ROOT, 'ods/demo3/fixtures/snapshots/so101-public'), snapDir, { recursive: true });
    const manifestPath = join(snapDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete manifest.files['conflicts.parquet'];
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
    writeFileSync(manifestPath, manifestBytes);

    const manifestSha = createHash('sha256').update(manifestBytes).digest('hex');

    const catalog = loadSnapshotCatalog();
    const entry = structuredClone(searchSnapshotCatalog('SO-101', { catalog }));
    entry.snapshot.dir = snapDir;
    entry.snapshot.manifest = manifestPath;
    entry.snapshot.manifestSha256 = manifestSha;

    assert.throws(
      () => verifySnapshotDirectory(entry),
      (error) => error instanceof ManifestError && /conflicts\.parquet/.test(error.message),
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('end-to-end ods:priora-query CLI executes real priora query and returns asserting_source, unresolved conflicts, SPDX license, and catalog metadata', () => {
  const stdout = execFileSync(
    process.execPath,
    [CLI_PATH, '--query', 'SO-101', '--json'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, PRIORA_BIN: prioraBinEnv() },
      encoding: 'utf8',
    },
  );
  const result = JSON.parse(stdout);

  assert.equal(result.catalogEntry.id, 'so101-public');
  assert.equal(result.catalogEntry.license, 'Apache-2.0');
  assert.ok(result.catalogEntry.publisher?.name);
  assert.ok(result.catalogEntry.retrievedAt);
  assert.match(result.verification.manifestSha256, /^[0-9a-f]{64}$/);
  assert.ok(Array.isArray(result.queryResult));
  assert.equal(result.queryResult.length, 2);

  const withConflict = result.queryResult.find(
    (row) => row.id === '1006labs/so101-table-clean-mujoco',
  );
  assert.ok(withConflict, 'expected dataset row with unresolved conflict');
  assert.equal(withConflict.license, 'MIT');
  assert.match(withConflict.asserting_source, /^https:\/\//);
  assert.deepEqual(withConflict.unresolved_conflict_ids, [
    'conflict:so101-table-clean-mujoco-fps',
  ]);

  const cleanRow = result.queryResult.find(
    (row) => row.id === 'arash2060/so101-generalist-pretrain-v1',
  );
  assert.ok(cleanRow, 'expected clean dataset row');
  assert.equal(cleanRow.license, 'Apache-2.0');
  assert.match(cleanRow.asserting_source, /^https:\/\//);
  assert.deepEqual(cleanRow.unresolved_conflict_ids, []);
});

test('CLI exits 2 when catalog search has no match', () => {
  let exitCode = null;
  let stderr = '';
  try {
    execFileSync(
      process.execPath,
      [CLI_PATH, '--query', 'unknown-robot-999'],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, PRIORA_BIN: prioraBinEnv() },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  } catch (error) {
    exitCode = error.status;
    stderr = error.stderr;
  }
  assert.equal(exitCode, 2);
  assert.match(stderr, /not found/i);
});
