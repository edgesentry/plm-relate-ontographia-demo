// Run-time check of the pinned upstream Lean PLM draft schema.
//
// The upstream file is never committed to this repository. It is fetched when
// `--verify-upstream-schema` is given, accepted only if the SHA-256 of the
// downloaded bytes equals the pin in ods/demo2/upstream/lplm-pin.json, and
// then used to validate every exported entity. Every failure throws, so the
// caller stops instead of continuing without the check.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { schemaErrors } from './schema-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const UPSTREAM_PIN_PATH = join(HERE, '..', 'upstream', 'lplm-pin.json');
export const UPSTREAM_PIN = Object.freeze(JSON.parse(readFileSync(UPSTREAM_PIN_PATH, 'utf8')));
const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 20000;

/** The upstream schema could not be fetched, or is not the pinned file. */
export class UpstreamError extends Error {}

/** Raw GitHub URL of the pinned file. */
export function pinnedSchemaUrl(pin = UPSTREAM_PIN) {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(pin.repository);
  if (!match) throw new UpstreamError('the pin names no GitHub repository: ' + pin.repository);
  if (!/^[0-9a-f]{40}$/.test(pin.commit)) throw new UpstreamError('the pin has no 40-hex commit: ' + pin.commit);
  if (!/^[A-Za-z0-9_.-]+$/.test(pin.path) || pin.path.startsWith('.')) {
    throw new UpstreamError('the pin path is not a plain file name: ' + pin.path);
  }
  return 'https://raw.githubusercontent.com/' + match[1] + '/' + pin.commit + '/' + pin.path;
}

/** Read a response body, stopping as soon as it exceeds MAX_BYTES. */
async function readLimited(response) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.length;
    if (total > MAX_BYTES) {
      throw new UpstreamError('upstream schema is larger than ' + MAX_BYTES + ' bytes');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Fetch the upstream schema and check its digest.
 *
 * @param {{ url?: string, sha256?: string, fetchImpl?: typeof fetch }} [options]
 *   `url` and `fetchImpl` exist so tests can serve a synthetic schema; the
 *   digest defaults to the pin and the bytes must always match it.
 * @returns {Promise<{ definitions: object, sha256: string, url: string }>}
 */
export async function fetchUpstreamSchema(options = {}) {
  const url = options.url ?? pinnedSchemaUrl();
  const expected = options.sha256 ?? UPSTREAM_PIN.sha256;
  if (!/^https?:\/\//.test(url)) throw new UpstreamError('upstream schema URL must be http(s): ' + url);
  let bytes;
  try {
    const response = await (options.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status !== 200) {
      throw new UpstreamError('upstream schema fetch failed: HTTP ' + response.status + ' from ' + url);
    }
    bytes = await readLimited(response);
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError('upstream schema fetch failed: ' + url + ': ' + (error.cause?.code ?? error.message));
  }
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) {
    throw new UpstreamError('digest mismatch: the upstream schema is sha256 ' + actual + ', the pin records ' + expected);
  }
  let definitions;
  try {
    definitions = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new UpstreamError('the upstream schema is not valid JSON');
  }
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(definitions) || !isObject(definitions.$defs)) {
    throw new UpstreamError('the upstream schema has no $defs object');
  }
  return { definitions, sha256: actual, url };
}

/**
 * Validate each exported entity against the fetched definitions.
 *
 * @param {Record<string, object[]>} entities envelope.entities
 * @param {object} definitions the fetched schema document
 * @returns {string[]} violations; empty when every entity passes
 */
export function upstreamEntityErrors(entities, definitions) {
  const errors = [];
  for (const [type, list] of Object.entries(entities)) {
    list.forEach((entity, index) => {
      errors.push(...schemaErrors({ $ref: '#/$defs/' + type }, entity, {
        root: definitions, path: '$.entities.' + type + '[' + index + ']', checkAll: false,
      }));
    });
  }
  return errors;
}
