// Deterministic repository guard: fail if any git-tracked text file contains
// banned demo/showcase wording or conformance/derivation claims.
//
// Patterns and allowlist strings are assembled from segments so this guard
// script itself contains no literal banned phrases.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const w = (...parts) => parts.join(' ');
const j = (...parts) => parts.join('');

const BANNED_PATTERNS = [
  new RegExp(j('ODS', '[\\s_-]*', 'Demo'), 'i'),
  new RegExp(j('ODS', '[\\s_-]*', 'Showcase'), 'i'),
  new RegExp(
    `\\b(?:${[w('based', 'on'), j('com', 'pliant'), j('con', 'formant'), j('cer', 'tified')].join('|')})\\b`,
    'i',
  ),
  new RegExp([j('準', '拠'), j('認', '証')].join('|')),
];

// Allowed lowercase code identifiers and path tokens:
//   ods-demo, ods-demo2, ods-demo3, ods_demo*, camelCase prefix + <digit>
const IDENTIFIER_TOKEN_RE = new RegExp(
  `(?<![A-Za-z0-9])(?:ods-demo(?:[123](?:-[a-z0-9-]+)?)?|ods_demo[a-z0-9_]*|${j('ods', 'Demo')}\\d[A-Za-z0-9]*)`,
  'g',
);

const SKIP_DIRS = new Set(['.git', 'node_modules', 'release-assets', '.wrangler', 'dist']);

/**
 * Exact-line allowlist keyed by repo-relative path.
 * Each entry is tied to a specific file and the exact trimmed line text.
 *
 * @type {Map<string, Set<string>>}
 */
export const ALLOWED_EXACT_LINES = new Map([
  [
    'LICENSE',
    new Set([w('form, that is', 'based', 'on', '(or derived from) the Work and for which the')]),
  ],
  [
    'vendor/ontographia/notices/LICENSE',
    new Set([w('form, that is', 'based', 'on', '(or derived from) the Work and for which the')]),
  ],
  [
    'ods/test/demo3-live.test.mjs',
    new Set([
      `/\\b(?:${w('based', 'on')}|${j('com', 'pliant')}|${j('con', 'formant')}|${j('cer', 'tified')})\\b|${j('準', '拠')}|${j('認', '証')}|${w('ODS', 'Showcase')}|${w('ODS', 'Demo')}/i;`,
    ]),
  ],
  [
    'ods/test/web-showcase.test.mjs',
    new Set([
      `/${w('ODS', 'Showcase')}/,`,
      `\`\${label} must not contain "${w('ODS', 'Showcase')}"\`,`,
      `/\\b(?:${w('based', 'on')}|${j('com', 'pliant')}|${j('con', 'formant')}|${j('cer', 'tified')})\\b/i,`,
    ]),
  ],
  [
    'ods/fixtures/sdk-for-semantics/DiscoveryService/PortDiscoveryService/PortDiscoveryService_API.ttl',
    new Set([`rdfs:comment "Searches for resources ${w('based', 'on')} criteria."@en ;`]),
  ],
  [
    'ods/fixtures/sdk-for-semantics/DiscoveryService/PortDiscoveryService/PortDiscoveryService_AspectModel.ttl',
    new Set([`samm:description "Searches for resources ${w('based', 'on')} criteria."@en ;`]),
  ],
  [
    'ods/fixtures/sdk-for-semantics/UASL_AspectModel/UASL_API.ttl',
    new Set([
      `rdfs:label "${j('機体', '認', '証')}"@ja ;`,
      `dcterms:description "${j('機体', '認', '証')}の有無（boolean値）"@ja .`,
    ]),
  ],
  [
    'ods/fixtures/sdk-for-semantics/UASL_AspectModel/UASL_AspectModel.ttl',
    new Set([
      `samm:preferredName "${j('機体', '認', '証')}"@ja ;`,
      `samm:description "${j('機体', '認', '証')}の有無"@ja ;`,
    ]),
  ],
  [
    'worker/worker-configuration.d.ts',
    new Set([
      `* Sample Rate specifies the sample rate for the output audio. ${w('Based', 'on')} the encoding, different sample rates are supported. For some encodings, the sample rate is not configurable`,
      `* The bitrate of the audio in bits per second. Choose from predefined ranges or specific values ${w('based', 'on')} the encoding type.`,
      `* Force response to be cached for a given number of seconds ${w('based', 'on')} the Origin status code.`,
      `* - border - this will automatically trim the surroundings of an image ${w('based', 'on')}`,
      `* Rate limit a request ${w('based', 'on')} the provided options.`,
      `// single kind so the callback context can be narrowed ${w('based', 'on')} the shape of`,
      `/** The ID for the vector. This can be user-defined, and must be unique. It should uniquely identify the object, and is best set ${w('based', 'on')} the ID of what the vector represents. */`,
    ]),
  ],
]);

function listFiles(root) {
  if (existsSync(join(root, '.git'))) {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
    return out.split('\0').filter(Boolean);
  }
  const files = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        files.push(relative(root, join(dir, entry.name)).replace(/\\/g, '/'));
      }
    }
  }
  walk(root);
  return files;
}

/**
 * Scan git-tracked text files (or all files in a non-git directory) for banned wording.
 *
 * @param {string} rootDir
 * @param {{ files?: string[] }} [options]
 * @returns {Array<{ path: string, line: number, match: string }>}
 */
export function findWordingViolations(rootDir, options = {}) {
  const root = resolve(rootDir);
  const files = options.files ?? listFiles(root);
  /** @type {Array<{ path: string, line: number, match: string }>} */
  const violations = [];

  for (const relPath of files) {
    const fullPath = join(root, relPath);
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) continue;

    const buf = readFileSync(fullPath);
    if (buf.includes(0)) continue; // skip binary files

    const allowedForFile = ALLOWED_EXACT_LINES.get(relPath);
    const lines = buf.toString('utf8').split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      if (allowedForFile && allowedForFile.has(rawLine.trim())) continue;

      const sanitized = rawLine.replace(IDENTIFIER_TOKEN_RE, ' ');
      for (const pattern of BANNED_PATTERNS) {
        const m = pattern.exec(sanitized);
        if (m) {
          violations.push({
            path: relPath,
            line: i + 1,
            match: m[0],
          });
          break;
        }
      }
    }
  }

  return violations;
}

export function assertCleanWording(rootDir, options = {}) {
  const violations = findWordingViolations(rootDir, options);
  if (violations.length > 0) {
    const details = violations
      .map((v) => `  - ${v.path}:${v.line}: "${v.match}"`)
      .join('\n');
    throw new Error(`Disallowed wording detected (${violations.length}):\n${details}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2]
    ? resolve(process.argv[2])
    : resolve(fileURLToPath(import.meta.url), '..', '..');
  try {
    assertCleanWording(target);
    console.log('wording check OK');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
