// Deterministic repository guard: fail if any retired custom native-YAML
// schema file or format reference is reintroduced.
//
// Patterns are assembled from segments so this guard script itself never
// contains a literal retired filename extension or adapter identifier.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const NATIVE_EXT_YAML = `.${['native', 'yaml'].join('.')}`;
const NATIVE_EXT_YML = `.${['native', 'yml'].join('.')}`;
const NATIVE_ADAPTER = ['native', 'yaml'].join('_');

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'release-assets',
  '.wrangler',
]);

const SKIP_PREFIXES = [
  'dist/',
  'farmbot/dist/farmbot.relate-store/',
  'farmbot/third_party/',
];

const TEXT_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.gitignore',
  '.html',
  '.js',
  '.json',
  '.jsonc',
  '.md',
  '.mjs',
  '.sh',
  '.sql',
  '.ts',
  '.tsx',
  '.ttl',
  '.txt',
  '.yaml',
  '.yml',
]);

function isTextFile(relPath) {
  const lower = relPath.toLowerCase();
  for (const ext of TEXT_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

/**
 * Scan a directory tree for retired native-YAML files or references.
 *
 * @param {string} rootDir
 * @returns {Array<{ kind: 'file' | 'reference', path: string, line?: number, match: string }>}
 */
export function findNativeYamlViolations(rootDir) {
  const root = resolve(rootDir);
  /** @type {Array<{ kind: 'file' | 'reference', path: string, line?: number, match: string }>} */
  const violations = [];

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      const relPath = relative(root, fullPath).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (SKIP_PREFIXES.some((prefix) => `${relPath}/`.startsWith(prefix))) continue;
        walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;

      if (relPath.endsWith(NATIVE_EXT_YAML) || relPath.endsWith(NATIVE_EXT_YML)) {
        violations.push({
          kind: 'file',
          path: relPath,
          match: relPath.endsWith(NATIVE_EXT_YAML) ? NATIVE_EXT_YAML : NATIVE_EXT_YML,
        });
        continue;
      }

      if (!isTextFile(relPath)) continue;
      // Skip large generated artifacts (> 2 MiB) that cannot hold source references.
      if (statSync(fullPath).size > 2 * 1024 * 1024) continue;

      const text = readFileSync(fullPath, 'utf8');
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        for (const needle of [NATIVE_EXT_YAML, NATIVE_EXT_YML, NATIVE_ADAPTER]) {
          if (line.includes(needle)) {
            violations.push({
              kind: 'reference',
              path: relPath,
              line: i + 1,
              match: needle,
            });
          }
        }
      }
    }
  }

  walk(root);
  return violations;
}

export function assertNoNativeYaml(rootDir) {
  const violations = findNativeYamlViolations(rootDir);
  if (violations.length > 0) {
    const details = violations
      .map((v) =>
        v.kind === 'file'
          ? `  - forbidden file: ${v.path}`
          : `  - forbidden reference (${v.match}): ${v.path}:${v.line}`,
      )
      .join('\n');
    throw new Error(`Retired ontology format detected (${violations.length}):\n${details}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ? resolve(process.argv[2]) : resolve(fileURLToPath(import.meta.url), '..', '..');
  try {
    assertNoNativeYaml(target);
    console.log('no-native-yaml check OK');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
