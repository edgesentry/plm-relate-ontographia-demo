// Engine loading for the ODS demo: the vendored SAMM-capable Ontographia WASM
// and the Relate WASM used to execute the compiled Cypher.
//
// The published `@edgesentry/ontographia-wasm` release does not include the
// SAMM adapter yet, so the module bytes are vendored under
// `ods/vendor/ontographia-wasm/` from a pinned upstream commit (read
// `PROVENANCE.md` there). The digest below is verified before instantiation;
// a mismatch is a hard failure. The JS loader is the published package's
// `loadOntographia(bytes)` — it accepts module bytes, so no fork is kept.

import { loadOntographia } from '@edgesentry/ontographia-wasm';
import initRelate, { RelateDb } from '@relate/relate-wasm';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

/** Vendored module location, relative to the repository root. */
export const ONTOGRAPHIA_WASM_RELPATH = 'ods/vendor/ontographia-wasm/ontographia_wasm.wasm';

/** sha256 of the vendored module bytes (see the PROVENANCE.md beside them). */
export const ONTOGRAPHIA_WASM_SHA256 =
  '720fc4acb023cb59fba97e2450ba6ae07d3902cc18c72c42a049d564288202d9';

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
 * Verify the vendored Ontographia WASM digest.
 *
 * @param {string} [root] Repository root.
 * @param {string} [expectedSha256] Digest to expect.
 * @returns {string} The digest actually found.
 * @throws {Error} When the bytes differ from `expectedSha256`.
 */
export function verifyVendoredOntographia(
  root = REPO_ROOT,
  expectedSha256 = ONTOGRAPHIA_WASM_SHA256,
) {
  const bytes = readRepoFile(root, ONTOGRAPHIA_WASM_RELPATH);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== expectedSha256) {
    throw new Error(
      `vendored Ontographia WASM digest mismatch for ${ONTOGRAPHIA_WASM_RELPATH}: ` +
        `expected ${expectedSha256}, found ${digest}`,
    );
  }
  return digest;
}

/**
 * Instantiate the vendored SAMM-capable Ontographia engine.
 *
 * @param {string} [root] Repository root.
 * @param {string} [expectedSha256] Digest the vendored bytes must match.
 * @returns {Promise<{ abiVersion: number, buildCypher: (ontology: string,
 *   intent: object, options?: { dialect?: string, ontologyPathHint?: string }) =>
 *   { query: string, params: Record<string, unknown> } }>}
 * @throws {Error} When the vendored digest check fails.
 */
export async function loadVendoredOntographia(
  root = REPO_ROOT,
  expectedSha256 = ONTOGRAPHIA_WASM_SHA256,
) {
  verifyVendoredOntographia(root, expectedSha256);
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
