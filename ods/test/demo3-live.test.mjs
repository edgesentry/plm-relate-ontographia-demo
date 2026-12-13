import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { REPO_ROOT } from '../demo3/lib/run.mjs';

const SNAPSHOT_DIR = join(REPO_ROOT, 'ods/demo3/fixtures/snapshots/so101-public');
const EXPECTED_QUERY_ARTIFACT = JSON.parse(
  readFileSync(join(REPO_ROOT, 'ods/demo3/fixtures/so101-query-result.json'), 'utf8'),
);

function sha256HexSync(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function buildOfflineLiveFixtures(overrides = {}) {
  const snapshotId = overrides.snapshotId ?? 'so101-20261213-fixture-1';
  const snapshotPath = overrides.snapshotPath ?? `snapshots/${snapshotId}`;
  const pointerUrl =
    overrides.pointerUrl ?? 'https://snapshots.edgesentry.io/v1/latest/manifest.json';

  const rawManifest = JSON.parse(readFileSync(join(SNAPSHOT_DIR, 'manifest.json'), 'utf8'));
  rawManifest.snapshot_id = snapshotId;
  const manifestBytes = Buffer.from(JSON.stringify(rawManifest, null, 2));

  const fileBuffers = {
    'manifest.json': manifestBytes,
  };
  const pointerFiles = {
    'manifest.json': { sha256: sha256HexSync(manifestBytes) },
  };
  for (const [fileName, meta] of Object.entries(rawManifest.files)) {
    const bytes = readFileSync(join(SNAPSHOT_DIR, fileName));
    fileBuffers[fileName] = bytes;
    pointerFiles[fileName] = { sha256: meta.sha256 };
  }

  const pointer = {
    format: 'priora-snapshot-pointer',
    data_format_major: '1',
    snapshot_id: snapshotId,
    schema_version: rawManifest.schema_version,
    min_priora_version: rawManifest.min_priora_version,
    snapshot_path: snapshotPath,
    files: pointerFiles,
    ...overrides.pointerPatch,
  };
  const pointerBytes = Buffer.from(JSON.stringify(pointer, null, 2));

  const baseUrl = `https://snapshots.edgesentry.io/v1/${snapshotPath}/`;
  const urlMap = new Map([[pointerUrl, pointerBytes]]);
  for (const [fileName, bytes] of Object.entries(fileBuffers)) {
    urlMap.set(`${baseUrl}${fileName}`, bytes);
  }

  const requestedUrls = [];
  const fetchBytes = async (url) => {
    requestedUrls.push(url);
    const bytes = urlMap.get(url);
    if (!bytes) {
      throw new Error(`Unexpected offline fetch URL: ${url}`);
    }
    return new Uint8Array(bytes);
  };

  return { pointer, pointerUrl, baseUrl, urlMap, requestedUrls, fetchBytes };
}

test('parsePointerManifest validates priora-snapshot-pointer format, snapshot_path, and file digests', async () => {
  const { parsePointerManifest, resolveSnapshotBaseUrl } = await import(
    '../../src/ods/demo3-runner.mjs'
  );
  const { pointer, pointerUrl } = buildOfflineLiveFixtures();

  const parsed = parsePointerManifest(pointer);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.pointer.snapshot_id, pointer.snapshot_id);
  assert.equal(parsed.pointer.snapshot_path, pointer.snapshot_path);

  const resolved = resolveSnapshotBaseUrl(pointerUrl, pointer.snapshot_path);
  assert.equal(
    resolved,
    `https://snapshots.edgesentry.io/v1/${pointer.snapshot_path}/`,
  );

  // Reject wrong format
  const badFormat = parsePointerManifest({ ...pointer, format: 'priora-snapshot' });
  assert.equal(badFormat.ok, false);
  assert.equal(badFormat.stage, 'pointer-error');

  // Reject path traversal in snapshot_path
  const traversal = parsePointerManifest({ ...pointer, snapshot_path: '../evil/snap' });
  assert.equal(traversal.ok, false);
  assert.equal(traversal.stage, 'pointer-error');

  // Reject missing required file hash
  const missingNodes = parsePointerManifest({
    ...pointer,
    files: {
      'manifest.json': pointer.files['manifest.json'],
      'edges.parquet': pointer.files['edges.parquet'],
      'conflicts.parquet': pointer.files['conflicts.parquet'],
    },
  });
  assert.equal(missingNodes.ok, false);
  assert.equal(missingNodes.stage, 'pointer-error');
});

test('runDemo3LiveBrowser fetches pointer, verifies every SHA-256 via Web Crypto, and queries Parquet locally offline', async () => {
  const { runDemo3LiveBrowser } = await import('../../src/ods/demo3-runner.mjs');
  const { pointerUrl, fetchBytes, requestedUrls } = buildOfflineLiveFixtures();

  const result = await runDemo3LiveBrowser({
    query: 'SO-101',
    pointerUrl,
    fetchBytes,
    now: () => '2026-12-13T15:00:00.000Z',
  });

  assert.equal(result.ok, true);
  assert.equal(result.entry.id, 'so101-20261213-fixture-1');
  assert.equal(result.entry.retrievedAt, '2026-12-13T15:00:00.000Z');
  assert.ok(result.entry.publisher?.name);
  assert.equal(result.entry.license, 'Apache-2.0');
  assert.equal(result.verification.ok, true);
  assert.equal(result.verification.snapshotId, 'so101-20261213-fixture-1');
  assert.ok(requestedUrls.includes(pointerUrl));
  assert.ok(
    requestedUrls.includes(
      'https://snapshots.edgesentry.io/v1/snapshots/so101-20261213-fixture-1/nodes.parquet',
    ),
  );

  // Local Parquet query must match committed real priora output 100%
  assert.deepEqual(result.queryResult, EXPECTED_QUERY_ARTIFACT.queryResult);
});

test('runDemo3LiveBrowser halts before querying when any snapshot file fails SHA-256 verification', async () => {
  const { runDemo3LiveBrowser } = await import('../../src/ods/demo3-runner.mjs');
  const { pointerUrl, fetchBytes } = buildOfflineLiveFixtures();

  const tampered = await runDemo3LiveBrowser({
    query: 'SO-101',
    pointerUrl,
    fetchBytes,
    tamperFile: 'nodes.parquet',
    now: () => '2026-12-13T15:00:00.000Z',
  });

  assert.equal(tampered.ok, false);
  assert.equal(tampered.stage, 'digest-mismatch');
  assert.equal(tampered.verification.fileName, 'nodes.parquet');
  assert.equal(tampered.queryResult, undefined);
});

test('runDemo3LiveBrowser halts when pointer manifest hash disagrees with snapshot manifest hash', async () => {
  const { runDemo3LiveBrowser } = await import('../../src/ods/demo3-runner.mjs');
  const fixture = buildOfflineLiveFixtures();
  // Corrupt the nodes.parquet sha256 inside the pointer manifest while keeping manifest.json valid
  const driftedPointer = structuredClone(fixture.pointer);
  driftedPointer.files['nodes.parquet'].sha256 = '0'.repeat(64);
  fixture.urlMap.set(fixture.pointerUrl, Buffer.from(JSON.stringify(driftedPointer)));

  const result = await runDemo3LiveBrowser({
    query: 'SO-101',
    pointerUrl: fixture.pointerUrl,
    fetchBytes: fixture.fetchBytes,
    now: () => '2026-12-13T15:00:00.000Z',
  });

  assert.equal(result.ok, false);
  assert.equal(result.stage, 'manifest-error');
  assert.equal(result.queryResult, undefined);
});

test('runDemo3LiveBrowser reports not-found without fetching snapshot files when query does not match', async () => {
  const { runDemo3LiveBrowser } = await import('../../src/ods/demo3-runner.mjs');
  const { pointerUrl, fetchBytes, requestedUrls } = buildOfflineLiveFixtures();

  const missing = await runDemo3LiveBrowser({
    query: 'unknown-robot-xyz',
    pointerUrl,
    fetchBytes,
    now: () => '2026-12-13T15:00:00.000Z',
  });

  assert.equal(missing.ok, false);
  assert.equal(missing.stage, 'not-found');
  assert.match(missing.reason, /not found/i);
  assert.deepEqual(requestedUrls, [pointerUrl]);
});

test('public/_headers CSP connect-src allows https://snapshots.edgesentry.io for Demo 3 live retrieval', () => {
  const headers = readFileSync(join(REPO_ROOT, 'public/_headers'), 'utf8');
  assert.match(
    headers,
    /connect-src[^;\n]*https:\/\/snapshots\.edgesentry\.io/,
    'public/_headers CSP connect-src must allow https://snapshots.edgesentry.io',
  );
});

test('groupConflicts and querySnapshotTables group by (conflict_id, subject) across multiple subjects', async () => {
  const { groupConflicts, querySnapshotTables } = await import(
    '../../src/ods/demo3-runner.mjs'
  );

  const conflicts = [
    {
      conflict_id: 'dataset-robot-type',
      subject: 'robot type of dataset-a',
      status: 'unresolved',
      claim_source_url: 'https://example.org/datasets/a',
    },
    {
      conflict_id: 'dataset-robot-type',
      subject: 'robot type of dataset-a',
      status: 'unresolved',
      claim_source_url: 'https://example.org/datasets/a/info.json',
    },
    {
      conflict_id: 'dataset-robot-type',
      subject: 'robot type of dataset-b',
      status: 'unresolved',
      claim_source_url: 'https://example.org/datasets/b',
    },
    {
      conflict_id: 'dataset-robot-type',
      subject: 'robot type of dataset-b',
      status: 'unresolved',
      claim_source_url: 'https://example.org/datasets/b/info.json',
    },
  ];

  const groups = groupConflicts(conflicts);
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups.map((g) => ({ id: g.id, subject: g.subject, claimCount: g.claims.length })),
    [
      { id: 'dataset-robot-type', subject: 'robot type of dataset-a', claimCount: 2 },
      { id: 'dataset-robot-type', subject: 'robot type of dataset-b', claimCount: 2 },
    ],
  );

  const nodes = [
    { kind: 'Robot', id: 'SO-101', label: 'SO-101' },
    {
      kind: 'Dataset',
      id: 'dataset-a',
      label: 'Dataset A',
      license: 'Apache-2.0',
      source_url: 'https://example.org/datasets/a',
      info_json_url: 'https://example.org/datasets/a/info.json',
    },
    {
      kind: 'Dataset',
      id: 'dataset-b',
      label: 'Dataset B',
      license: 'MIT',
      source_url: 'https://example.org/datasets/b',
      info_json_url: 'https://example.org/datasets/b/info.json',
    },
  ];
  const edges = [
    {
      relation: 'uses',
      from: 'dataset-a',
      to: 'SO-101',
      asserting_source: 'https://example.org/datasets/a',
    },
    {
      relation: 'uses',
      from: 'dataset-b',
      to: 'SO-101',
      asserting_source: 'https://example.org/datasets/b',
    },
  ];

  const out = querySnapshotTables({ nodes, edges, conflicts, robotId: 'SO-101' });
  assert.deepEqual(out.conflictsSummary, {
    totalGroups: 2,
    unresolvedCount: 2,
    resolvedCount: 0,
  });
  assert.deepEqual(
    out.rows.map((r) => ({ id: r.id, unresolved_conflict_ids: r.unresolved_conflict_ids })),
    [
      { id: 'dataset-a', unresolved_conflict_ids: ['dataset-robot-type'] },
      { id: 'dataset-b', unresolved_conflict_ids: ['dataset-robot-type'] },
    ],
  );
});

test('src/ods/App.tsx distinguishes manifest-error heading from SHA-256 mismatch heading', () => {
  const appSource = readFileSync(join(REPO_ROOT, 'src/ods/App.tsx'), 'utf8');
  assert.match(appSource, /demo3Verify\.stage === 'manifest-error'/);
  assert.match(appSource, /Manifest verification rejected \(results withheld\):/);
  assert.match(appSource, /Web Crypto SHA-256 verification rejected \(results withheld\):/);
});

test('Demo 3 source files and stylesheet contain zero restricted wording terms', () => {
  const restricted =
    /\b(?:based on|compliant|conformant|certified)\b|準拠|認証|ODS Showcase|ODS Demo/i;
  for (const rel of [
    'ods/index.html',
    'src/ods/App.tsx',
    'src/ods/demo3-runner.mjs',
    'src/ods/styles.css',
  ]) {
    const content = readFileSync(join(REPO_ROOT, rel), 'utf8');
    assert.doesNotMatch(
      content,
      restricted,
      `${rel} must not contain restricted wording terms`,
    );
  }
});
