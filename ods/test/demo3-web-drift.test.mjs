import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { REPO_ROOT } from '../demo3/lib/run.mjs';

const CLI_PATH = join(REPO_ROOT, 'ods/demo3/scripts/ods-demo3.mjs');
const COMMITTED_ARTIFACT_PATH = join(
  REPO_ROOT,
  'ods/demo3/fixtures/so101-query-result.json',
);

test('committed Demo 3 web JSON artifact matches live ods:priora-query --query SO-101 --json output', () => {
  assert.ok(
    existsSync(COMMITTED_ARTIFACT_PATH),
    `committed artifact missing: ${COMMITTED_ARTIFACT_PATH}`,
  );
  const committed = JSON.parse(readFileSync(COMMITTED_ARTIFACT_PATH, 'utf8'));

  const stdout = execFileSync(
    process.execPath,
    [CLI_PATH, '--query', 'SO-101', '--json'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, PRIORA_BIN: process.env.PRIORA_BIN || 'priora' },
      encoding: 'utf8',
    },
  );
  const live = JSON.parse(stdout);

  assert.deepEqual(
    committed,
    live,
    'committed ods/demo3/fixtures/so101-query-result.json drifted from live priora query output',
  );
});
