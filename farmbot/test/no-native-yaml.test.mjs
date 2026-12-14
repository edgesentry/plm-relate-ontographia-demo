import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  assertNoNativeYaml,
  findNativeYamlViolations,
} from '../../scripts/check-no-native-yaml.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');

const RETIRED_EXT = `.${['native', 'yaml'].join('.')}`;
const RETIRED_ADAPTER = ['native', 'yaml'].join('_');

test('repository contains zero retired native-YAML files or adapter references', () => {
  const violations = findNativeYamlViolations(ROOT);
  assert.deepEqual(violations, []);
  assert.doesNotThrow(() => assertNoNativeYaml(ROOT));
});

test('guard fails deterministically if a retired ontology file is reintroduced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-native-file-'));
  try {
    writeFileSync(join(dir, `example${RETIRED_EXT}`), 'classes: []\n');
    const violations = findNativeYamlViolations(dir);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].kind, 'file');
    assert.equal(violations[0].path, `example${RETIRED_EXT}`);
    assert.throws(() => assertNoNativeYaml(dir), /forbidden file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard fails deterministically if a retired adapter reference is reintroduced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-native-ref-'));
  try {
    writeFileSync(join(dir, 'sample.mjs'), `const adapter = '${RETIRED_ADAPTER}';\n`);
    const violations = findNativeYamlViolations(dir);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].kind, 'reference');
    assert.equal(violations[0].path, 'sample.mjs');
    assert.equal(violations[0].line, 1);
    assert.throws(() => assertNoNativeYaml(dir), /forbidden reference/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard scans farmbot/dist/ while still skipping root dist/', () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-native-farmbot-dist-'));
  try {
    mkdirSync(join(dir, 'dist'), { recursive: true });
    writeFileSync(join(dir, 'dist', 'bundle.js'), `const ignored = '${RETIRED_ADAPTER}';\n`);

    mkdirSync(join(dir, 'farmbot', 'dist'), { recursive: true });
    writeFileSync(
      join(dir, 'farmbot', 'dist', 'farmbot.seed.json'),
      JSON.stringify({ adapter: RETIRED_ADAPTER }),
    );
    writeFileSync(join(dir, 'farmbot', 'dist', `retired${RETIRED_EXT}`), 'classes: []\n');

    const violations = findNativeYamlViolations(dir);
    assert.equal(violations.length, 2);
    assert.deepEqual(
      violations.map((v) => ({ kind: v.kind, path: v.path })).sort((a, b) => a.path.localeCompare(b.path)),
      [
        { kind: 'reference', path: 'farmbot/dist/farmbot.seed.json' },
        { kind: 'file', path: `farmbot/dist/retired${RETIRED_EXT}` },
      ],
    );
    assert.throws(() => assertNoNativeYaml(dir), /farmbot\/dist\//);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard scans .sql files for retired adapter or schema references', () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-native-sql-'));
  try {
    mkdirSync(join(dir, 'farmbot', 'oracle'), { recursive: true });
    writeFileSync(
      join(dir, 'farmbot', 'oracle', 'sample.sql'),
      `-- generated from ${RETIRED_ADAPTER}\nSELECT 1;\n`,
    );
    const violations = findNativeYamlViolations(dir);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].kind, 'reference');
    assert.equal(violations[0].path, 'farmbot/oracle/sample.sql');
    assert.equal(violations[0].line, 1);
    assert.throws(() => assertNoNativeYaml(dir), /forbidden reference/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guard scans .gitignore files for retired adapter or schema references', () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-native-gitignore-'));
  try {
    writeFileSync(join(dir, '.gitignore'), `*${RETIRED_EXT}\n`);
    const violations = findNativeYamlViolations(dir);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].kind, 'reference');
    assert.equal(violations[0].path, '.gitignore');
    assert.equal(violations[0].line, 1);
    assert.throws(() => assertNoNativeYaml(dir), /forbidden reference/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
