import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ALLOWED_EXACT_LINES,
  assertCleanWording,
  findWordingViolations,
} from '../../scripts/check-wording.mjs';

const w = (...parts) => parts.join(' ');

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('detects banned phrases with file:line', () => {
  withTempDir('wording-banned-', (dir) => {
    writeFileSync(join(dir, 'README.md'), `# ${w('ODS', 'Demo')} 1\n`, 'utf8');
    writeFileSync(
      join(dir, 'notes.md'),
      `Line one ok\nSee ${w('ODS', 'Showcase')} and ${w('based', 'on')} spec.\n`,
      'utf8',
    );
    writeFileSync(join(dir, 'ja.md'), `${['準', '拠'].join('')}しています\n`, 'utf8');

    const violations = findWordingViolations(dir);
    assert.deepEqual(violations, [
      { path: 'README.md', line: 1, match: w('ODS', 'Demo') },
      { path: 'ja.md', line: 1, match: ['準', '拠'].join('') },
      { path: 'notes.md', line: 2, match: w('ODS', 'Showcase') },
    ]);
    assert.throws(() => assertCleanWording(dir), /README\.md:1/);
  });
});

test('ignores allowed identifier and path tokens', () => {
  withTempDir('wording-ident-', (dir) => {
    writeFileSync(
      join(dir, 'sample.mjs'),
      [
        "import './ods-demo.mjs';",
        "const fmt = 'ods-demo2-lplm-exchange-v1';",
        "const cat = 'ods-demo3-snapshot-catalog-v1';",
        'const odsDemo3Mobile = { docOverflow: false };',
        'const ods_demo_flag = true;',
      ].join('\n'),
      'utf8',
    );
    const violations = findWordingViolations(dir);
    assert.deepEqual(violations, []);
    assert.doesNotThrow(() => assertCleanWording(dir));
  });
});

test('ignores allowlisted exact line in allowlisted file, reports same phrase in non-allowlisted file', () => {
  withTempDir('wording-allow-', (dir) => {
    const allowlistedRel = 'LICENSE';
    const [exactLine] = [...ALLOWED_EXACT_LINES.get(allowlistedRel)];

    writeFileSync(join(dir, allowlistedRel), `${exactLine}\n`, 'utf8');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'other.md'), `${exactLine}\n`, 'utf8');

    const violations = findWordingViolations(dir);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].path, 'docs/other.md');
    assert.equal(violations[0].line, 1);
    assert.throws(() => assertCleanWording(dir), /docs\/other\.md:1/);
  });
});
