// Load a pinned SAMM Aspect Model through the Ontographia SAMM adapter.
//
// `loadAspectModel` reads the file, records its SHA-256 digest, and proves the
// adapter actually loaded vocabulary by probing every `samm:Aspect` /
// `samm:Entity` it declares with a minimal Intent. A file that yields no
// successfully probed class is an error, never a successful load: the demo
// must not pretend an empty ontology is queryable.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandTerm, localName, parseDocument, parsePrefixes } from './turtle.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

const SAMM_ASPECT_TYPE = 'urn:samm:org.eclipse.esmf.samm:meta-model:2.1.0#Aspect';
const SAMM_ENTITY_TYPE = 'urn:samm:org.eclipse.esmf.samm:meta-model:2.1.0#Entity';

/**
 * The probe Intent used for one class: alias-only return, limit 1. It is the
 * smallest Intent the compiler accepts for any class, including classes with
 * no properties, and it compiles to `MATCH (probe:Class) RETURN probe AS
 * probe LIMIT 1`.
 *
 * @param {string} className
 * @returns {object}
 */
export function probeIntent(className) {
  return {
    start: { class: className, alias: 'probe' },
    return: [{ alias: 'probe', as_name: 'probe' }],
    limit: 1,
  };
}

/**
 * Local names of every subject declared `a samm:Aspect` or `a samm:Entity`.
 *
 * @param {string} text Aspect Model Turtle text.
 * @returns {string[]} Declaration order.
 */
export function declaredClasses(text) {
  const prefixes = parsePrefixes(text);
  const names = [];
  for (const statement of parseDocument(text)) {
    const types = statement.types.map((token) => expandTerm(token, prefixes));
    if (types.includes(SAMM_ASPECT_TYPE) || types.includes(SAMM_ENTITY_TYPE)) {
      names.push(localName(statement.subject));
    }
  }
  return [...new Set(names)];
}

/** @param {string} path @returns {string} Posix path relative to the repository root when possible. */
function displayPath(path) {
  const absolute = resolve(path);
  const fromRepo = relative(REPO_ROOT, absolute);
  if (fromRepo !== '' && !fromRepo.startsWith('..')) {
    return fromRepo.split('\\').join('/');
  }
  return absolute.split('\\').join('/');
}

/**
 * Load an Aspect Model file and verify the SAMM adapter understands it.
 *
 * @param {{ abiVersion: number, buildCypher: (ontology: string, intent: object,
 *   options?: { dialect?: string, ontologyPathHint?: string }) => { query: string, params: object } }} engine
 *   A loaded Ontographia engine (the published SAMM-capable build).
 * @param {string} path Repo-relative (or absolute) `*_AspectModel.ttl` path.
 * @returns {{ path: string, sha256: string, text: string, hint: string, classes: string[] }}
 *   `path` is repo-relative, `sha256` is the file digest, `hint` is the file
 *   name passed to `buildCypher`, `classes` are the probed class names.
 * @throws {Error} When the file is missing or loads as an empty ontology.
 */
export function loadAspectModel(engine, path) {
  if (typeof engine?.buildCypher !== 'function') {
    throw new Error('loadAspectModel requires an Ontographia engine');
  }
  if (typeof path !== 'string' || path === '') {
    throw new Error('loadAspectModel requires a path');
  }
  const absolutePath = isAbsolute(path) ? path : resolve(REPO_ROOT, path);
  if (!existsSync(absolutePath)) {
    throw new Error(`Aspect Model file not found: ${displayPath(absolutePath)}`);
  }

  const loaded = loadAspectModelBytes(engine, readFileSync(absolutePath), {
    path: displayPath(absolutePath),
    hint: basename(absolutePath),
  });
  return loaded;
}

/**
 * Load Aspect Model bytes that did not come from a pinned file (for example a
 * Stage 2 download) with the same digest and empty-ontology guard.
 *
 * @param {object} engine A loaded Ontographia engine, as for `loadAspectModel`.
 * @param {Uint8Array} bytes The Aspect Model Turtle bytes.
 * @param {{ path: string, hint: string }} source `path` is reported as the
 *   source (a repo-relative path or a URL); `hint` is the file name passed to
 *   `buildCypher`.
 * @returns {{ path: string, sha256: string, text: string, hint: string, classes: string[] }}
 * @throws {Error} When the bytes load as an empty ontology.
 */
export function loadAspectModelBytes(engine, bytes, source) {
  if (typeof engine?.buildCypher !== 'function') {
    throw new Error('loadAspectModelBytes requires an Ontographia engine');
  }
  const { path, hint } = source ?? {};
  if (typeof path !== 'string' || path === '' || typeof hint !== 'string' || hint === '') {
    throw new Error('loadAspectModelBytes requires a source path and hint');
  }
  const text = Buffer.from(bytes).toString('utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  const classes = [];
  for (const className of declaredClasses(text)) {
    try {
      engine.buildCypher(text, probeIntent(className), {
        dialect: 'cypher25',
        ontologyPathHint: hint,
      });
      classes.push(className);
    } catch {
      // This declaration did not probe successfully; it counts as absent.
    }
  }
  if (classes.length === 0) {
    throw new Error(`Aspect Model loaded as an empty ontology: ${path}`);
  }
  classes.sort();

  return {
    path,
    sha256,
    text,
    hint,
    classes,
  };
}
