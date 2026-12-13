// The CLI contract: `node ods/scripts/ods-demo.mjs --service ... --intent ...`
// exits 0 for a successful run, 2 for an unresolved service, 3 for a
// rejected Intent, and 1 for bad usage.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  LANDING_PORTS_INTENT,
  ROOT,
  UASL_SERVICE_ID,
  UNRESOLVABLE_SERVICE_ID,
  UNKNOWN_TERM_INTENT,
} from './helpers.mjs';

const SCRIPT = join(ROOT, 'ods', 'scripts', 'ods-demo.mjs');

/**
 * Run the CLI once and assert its exit code.
 *
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runCli(args) {
  const run = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(run.error, undefined, 'the CLI process must start');
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

test('a valid service and Intent exit 0 with the full report', () => {
  const run = runCli(['--service', UASL_SERVICE_ID, '--intent', LANDING_PORTS_INTENT]);
  assert.equal(run.status, 0);
  assert.match(run.stdout, /aspect model:\s+ods\/fixtures\/sdk-for-semantics\/UASL_AspectModel\/UASL_AspectModel\.ttl/);
  assert.match(run.stdout, /model sha256:\s+[0-9a-f]{64}/);
  assert.match(run.stdout, /graph sha256:\s+[0-9a-f]{64}/);
  assert.match(run.stdout, /executed cypher:/);
  assert.match(run.stdout, /param_0/);
  assert.match(run.stdout, /answer rows:\s+2/);
  assert.match(run.stdout, /South Heliport/);
});

test('the --json flag prints the result object and still exits 0', () => {
  const run = runCli([
    '--service', UASL_SERVICE_ID,
    '--intent', LANDING_PORTS_INTENT,
    '--json',
  ]);
  assert.equal(run.status, 0);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.serviceId, UASL_SERVICE_ID);
  assert.ok(Array.isArray(parsed.rows));
  assert.equal(parsed.rows.length, 2);
});

test('an unresolved service prints "unresolved: ..." and exits 2', () => {
  const run = runCli(['--service', UNRESOLVABLE_SERVICE_ID, '--intent', LANDING_PORTS_INTENT]);
  assert.equal(run.status, 2);
  assert.match(run.stdout, new RegExp(`^unresolved: ${UNRESOLVABLE_SERVICE_ID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `));
  assert.match(run.stdout, /no pinned \*_AspectModel\.ttl declares/);
});

test('a rejected Intent prints "rejected: ..." naming the term and exits 3', () => {
  const run = runCli(['--service', UASL_SERVICE_ID, '--intent', UNKNOWN_TERM_INTENT]);
  assert.equal(run.status, 3);
  assert.match(run.stdout, /^rejected: /);
  assert.match(run.stdout, /unknown relationship: landsAt/);
});

test('missing arguments print usage and exit 1', () => {
  const run = runCli([]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Usage: npm run ods:samm-query/);
});
