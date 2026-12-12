// Application-layer catalog reader: resolve a service to its Aspect Model.
//
// Stage 1 works from the recorded static catalog (`ods/catalog/
// static-catalog.json`) and the pinned ODS fixture files under
// `ods/fixtures/`. Resolution reads only the instance .ttl: the service
// subject's `dcterms:conformsTo` values are expanded, the `urn:samm:` ones
// are kept, and the pinned `*_AspectModel.ttl` file that declares exactly one
// of them `a samm:Aspect` wins. Zero or multiple candidates are reported as
// unresolved — never guessed by filename similarity. API and instance files
// are connection metadata and are never passed to `buildCypher`.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandTerm, parseDocument, parsePrefixes } from './turtle.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
/** Repository root, derived from this module's committed location. */
export const REPO_ROOT = resolve(HERE, '..', '..');
/** The pinned ODS fixtures directory. */
export const FIXTURES_ROOT = join(REPO_ROOT, 'ods', 'fixtures');
/** The recorded static catalog. */
export const CATALOG_PATH = join(REPO_ROOT, 'ods', 'catalog', 'static-catalog.json');

const CONFORMS_TO = 'http://purl.org/dc/terms/conformsTo';
const SAMM_ASPECT_TYPE = 'urn:samm:org.eclipse.esmf.samm:meta-model:2.1.0#Aspect';

/**
 * Read and parse the recorded static catalog.
 *
 * @param {string} [path] Defaults to the committed catalog file.
 * @returns {{ format?: string, services: Array<{serviceId: string, title: string, instance: string, api: string}> }}
 */
export function loadCatalog(path = CATALOG_PATH) {
  const catalog = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(catalog?.services)) {
    throw new Error(`catalog ${path} has no services list`);
  }
  return catalog;
}

/**
 * The expanded IRIs of every subject a Turtle document declares
 * `a samm:Aspect`.
 *
 * @param {string} text Aspect Model Turtle text.
 * @returns {string[]} Declaration order.
 */
export function declaredAspectUrns(text) {
  const prefixes = parsePrefixes(text);
  const aspectUrns = [];
  for (const statement of parseDocument(text)) {
    const types = statement.types.map((token) => expandTerm(token, prefixes));
    if (types.includes(SAMM_ASPECT_TYPE) && statement.subjectIri) {
      aspectUrns.push(statement.subjectIri);
    }
  }
  return aspectUrns;
}

/**
 * The expanded `dcterms:conformsTo` values an instance document states for
 * one service subject.
 *
 * @param {string} text Instance Turtle text.
 * @param {string} serviceId The service instance IRI.
 * @returns {{ described: boolean, conformsTo: string[] }} `described` is
 *   false when the document has no statement about `serviceId`.
 */
export function serviceConformsTo(text, serviceId) {
  const prefixes = parsePrefixes(text);
  const statements = parseDocument(text).filter(
    (statement) => statement.subjectIri === serviceId,
  );
  const conformsTo = new Set();
  for (const statement of statements) {
    for (const [predicate, objects] of statement.objectsByPredicate) {
      if (expandTerm(predicate, prefixes) !== CONFORMS_TO) continue;
      for (const token of objects) {
        const iri = expandTerm(token, prefixes);
        if (iri !== null) conformsTo.add(iri);
      }
    }
  }
  return { described: statements.length > 0, conformsTo: [...conformsTo] };
}

/**
 * Every pinned `*_AspectModel.ttl` under `fixturesRoot`, with the aspect URNs
 * it declares. Files under a top-level `test` directory are test fixtures,
 * not pinned Aspect Models, and are skipped.
 *
 * @param {string} fixturesRoot Absolute directory to scan recursively.
 * @returns {Array<{ path: string, aspectUrns: string[] }>} Absolute paths,
 *   each with the expanded IRIs of its `a samm:Aspect` declarations.
 */
export function findPinnedAspectModels(fixturesRoot) {
  const models = [];
  const walk = (directory, top) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (top && entry.name === 'test') continue;
        walk(entryPath, false);
        continue;
      }
      if (!entry.name.endsWith('_AspectModel.ttl')) continue;
      const aspectUrns = declaredAspectUrns(readFileSync(entryPath, 'utf8'));
      models.push({ path: entryPath, aspectUrns });
    }
  };
  walk(resolve(fixturesRoot), true);
  return models;
}

/**
 * A path for display and for `loadAspectModel`: repo-relative when the file
 * lives under the repository root (always the case for the committed
 * fixtures), otherwise relative to `fixturesRoot`.
 *
 * @param {string} absolutePath
 * @param {string} fixturesRoot
 * @returns {string} Posix-separated path.
 */
function toDisplayPath(absolutePath, fixturesRoot) {
  const fromRepo = relative(REPO_ROOT, absolutePath);
  if (fromRepo !== '' && !fromRepo.startsWith('..')) {
    return fromRepo.split('\\').join('/');
  }
  return relative(resolve(fixturesRoot), absolutePath).split('\\').join('/');
}

/**
 * Resolve a catalog service to the Aspect Model that declares its vocabulary.
 *
 * @param {{ services: Array<{serviceId: string, title?: string, instance: string, api?: string}> }} catalog
 *   The parsed static catalog.
 * @param {string} serviceId The service instance IRI.
 * @param {string} [fixturesRoot] Root the catalog's relative paths resolve
 *   against. Defaults to the committed `ods/fixtures` directory.
 * @returns {{ status: 'resolved', serviceId: string, aspectUrn: string, aspectModelPath: string } |
 *   { status: 'unresolved', serviceId: string, reason: string }}
 *   `aspectModelPath` is repo-relative for the committed fixtures.
 */
export function resolveService(catalog, serviceId, fixturesRoot = FIXTURES_ROOT) {
  if (!Array.isArray(catalog?.services)) {
    throw new Error('catalog has no services list');
  }
  if (typeof serviceId !== 'string' || serviceId === '') {
    throw new Error('serviceId must be a non-empty string');
  }
  const entry = catalog.services.find((service) => service.serviceId === serviceId);
  if (!entry) {
    return {
      status: 'unresolved',
      serviceId,
      reason: 'unknown serviceId: no such entry in the static catalog',
    };
  }

  const root = resolve(fixturesRoot);
  const instancePath = join(root, entry.instance);
  if (!existsSync(instancePath)) {
    return {
      status: 'unresolved',
      serviceId,
      reason: `instance file not found: ${entry.instance}`,
    };
  }

  const described = serviceConformsTo(readFileSync(instancePath, 'utf8'), serviceId);
  if (!described.described) {
    return {
      status: 'unresolved',
      serviceId,
      reason: `the instance file ${entry.instance} does not describe this serviceId`,
    };
  }

  const aspectUrns = new Set(described.conformsTo.filter((iri) => iri.startsWith('urn:samm:')));
  if (aspectUrns.size === 0) {
    return {
      status: 'unresolved',
      serviceId,
      reason:
        `the service declares no urn:samm: aspect URN through dcterms:conformsTo ` +
        `in ${entry.instance}`,
    };
  }

  const matches = [];
  for (const model of findPinnedAspectModels(root)) {
    for (const aspectUrn of model.aspectUrns) {
      if (aspectUrns.has(aspectUrn)) {
        matches.push({ aspectUrn, path: model.path });
      }
    }
  }
  if (matches.length === 1) {
    return {
      status: 'resolved',
      serviceId,
      aspectUrn: matches[0].aspectUrn,
      aspectModelPath: toDisplayPath(matches[0].path, root),
    };
  }
  if (matches.length === 0) {
    return {
      status: 'unresolved',
      serviceId,
      reason:
        `no pinned *_AspectModel.ttl declares ${[...aspectUrns].join(', ')} ` +
        `as a samm:Aspect`,
    };
  }
  const declared = matches.map((match) => `${match.aspectUrn} (${toDisplayPath(match.path, root)})`);
  return {
    status: 'unresolved',
    serviceId,
    reason: `ambiguous: ${matches.length} pinned Aspect Model declarations match: ${declared.join(', ')}`,
  };
}
