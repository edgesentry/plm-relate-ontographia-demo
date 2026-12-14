// Engine loading for the /ods/ demo: the published SAMM-capable Ontographia WASM
// from `node_modules/@edgesentry/ontographia-wasm` and the Relate WASM used to
// execute the compiled Cypher.

import { loadOntographia } from '@edgesentry/ontographia-wasm';
import initRelate, { RelateDb } from '@relate/relate-wasm';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

/** Ontographia WASM location inside the pinned `@edgesentry/ontographia-wasm` dependency. */
export const ONTOGRAPHIA_WASM_RELPATH =
  'node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm';

/** Relate WASM location inside the pinned `@relate/relate-wasm` dependency. */
export const RELATE_WASM_RELPATH = 'node_modules/@relate/relate-wasm/relate_bg.wasm';

/**
 * @param {string} root Repository root.
 * @param {string} relativePath File location relative to `root`.
 * @returns {Buffer}
 */
function readRepoFile(root, relativePath) {
  const path = join(root, relativePath);
  if (!existsSync(path)) {
    throw new Error(`required file is missing: ${relativePath}`);
  }
  return readFileSync(path);
}

/**
 * Instantiate the published SAMM-capable Ontographia engine from `node_modules`.
 *
 * @param {string} [root] Repository root.
 * @returns {Promise<{ abiVersion: number, buildCypher: (ontology: string,
 *   intent: object, options?: { dialect?: string, ontologyPathHint?: string }) =>
 *   { query: string, params: Record<string, unknown> } }>}
 */
export async function loadOntographiaEngine(root = REPO_ROOT) {
  const bytes = readRepoFile(root, ONTOGRAPHIA_WASM_RELPATH);
  return loadOntographia(bytes);
}

/**
 * Initialize the Relate WASM runtime (idempotent) and return the database
 * class. Each `new RelateDb()` is a fresh in-memory database.
 *
 * @param {string} [root] Repository root.
 * @returns {Promise<typeof RelateDb>}
 */
export async function loadRelate(root = REPO_ROOT) {
  await initRelate({ module_or_path: readRepoFile(root, RELATE_WASM_RELPATH) });
  return RelateDb;
}
