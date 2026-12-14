import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
