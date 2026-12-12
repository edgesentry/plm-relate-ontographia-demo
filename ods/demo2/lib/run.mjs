// ODS Demo 2, Stage 1: one organization's dataset -> document mismatch findings.
//
// Pipeline: recorded organization catalog -> resolve one dataset entry ->
// retrieve its graph, part page paths and Lean PLM export (each checked
// against the SHA-256 the catalog records) -> validate the export (the demo's
// own schema, then references and evidence; with verifyUpstream also every
// entity against the pinned upstream schema fetched at run time) -> require
// the export to name the same graph digest -> run
// the existing FarmBot document mismatch checks on that graph. Findings keep
// their evidence file and line and the executed Cypher; the tool reports
// where documents disagree and does not decide which one is correct.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadOntographia } from '@edgesentry/ontographia-wasm';
import initRelate, { RelateDb } from '@relate/relate-wasm';

import { INTENT_FILES } from '../../../src/farmbot/agent/checks.mjs';
import { collectFindings } from '../../../src/farmbot/agent/index.mjs';
import { parseRelationshipEndpoints } from '../../../src/farmbot/ontology-relationships.mjs';
import { buildSeedStatements, loadSeed } from '../../../src/farmbot/seed-load.mjs';
import { schemaErrors } from './schema-check.mjs';
import { fetchUpstreamSchema, UPSTREAM_PIN, upstreamEntityErrors } from './upstream.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..', '..');
export const ORG_CATALOG_PATH = join(REPO_ROOT, 'ods/demo2/catalog/organizations.json');
export const EXCHANGE_SCHEMA_PATH = join(REPO_ROOT, 'ods/demo2/schema/exchange.schema.json');
const ONTOLOGY_PATH = join(REPO_ROOT, 'farmbot/ontology/farmbot.native.yaml');
const CHECKS_DIR = join(REPO_ROOT, 'farmbot/checks');
const ONTOGRAPHIA_WASM = join(REPO_ROOT, 'node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm');
const RELATE_WASM = join(REPO_ROOT, 'node_modules/@relate/relate-wasm/relate_bg.wasm');
const SEED_FORMAT = 'farmbot-graph-v1';
const PART_SOURCES_FORMAT = 'farmbot-part-sources-v1';
const ENTITY_TYPES = ['ItemConfiguration', 'ItemDocument', 'ItemGroup', 'ProductionItem', 'ProductionProcess'];

/** The dataset entry is missing or one of its files cannot be found. */
export class UnresolvedError extends Error {}
/** A retrieved file does not match the digest the catalog or export records. */
export class DigestError extends Error {}
/** The Lean PLM export fails the demo schema, the references or the upstream schema. */
export class InvalidExportError extends Error {
  /** @param {string} message @param {string[]} errors */
  constructor(message, errors) {
    super(`${message}: ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`);
    this.errors = errors;
  }
}

/** @param {Uint8Array | string} bytes */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** @param {string} path */
function repoPath(path) {
  return isAbsolute(path) ? path : join(REPO_ROOT, path);
}

/** @param {string} [path] */
export function loadOrgCatalog(path = ORG_CATALOG_PATH) {
  const catalog = JSON.parse(readFileSync(path, 'utf8'));
  if (catalog?.format !== 'ods-demo2-org-catalog-v1' || !Array.isArray(catalog.datasets)) {
    throw new Error(`catalog ${path} is not an ods-demo2-org-catalog-v1 document`);
  }
  return catalog;
}

/**
 * Resolve one dataset entry and retrieve its files, checking each digest.
 * A missing entry or file is unresolved; it is never replaced by a guess.
 *
 * @param {string} datasetId
 * @param {{ catalogPath?: string }} [options]
 */
export function resolveDataset(datasetId, options = {}) {
  const catalog = loadOrgCatalog(options.catalogPath);
  const entries = catalog.datasets.filter((entry) => entry.id === datasetId);
  if (entries.length !== 1) {
    throw new UnresolvedError(
      entries.length === 0
        ? `unresolved: ${datasetId}: no such dataset in the organization catalog`
        : `unresolved: ${datasetId}: the catalog lists it ${entries.length} times`,
    );
  }
  const [entry] = entries;
  const files = {};
  for (const kind of ['graph', 'partSources', 'export']) {
    const ref = entry.distributions?.[kind];
    if (!ref || typeof ref.path !== 'string' || !/^[0-9a-f]{64}$/.test(ref.sha256 ?? '')) {
      throw new UnresolvedError(`unresolved: ${datasetId}: the catalog entry has no usable ${kind} distribution`);
    }
    const path = repoPath(ref.path);
    if (!existsSync(path)) {
      throw new UnresolvedError(`unresolved: ${datasetId}: ${kind} file ${ref.path} does not exist`);
    }
    const bytes = readFileSync(path);
    const actual = sha256(bytes);
    if (actual !== ref.sha256) {
      throw new DigestError(`digest mismatch: ${ref.path} is sha256 ${actual}, the catalog records ${ref.sha256}`);
    }
    files[kind] = { path: ref.path, sha256: actual, bytes };
  }
  return { entry, files };
}

/**
 * Validate an export offline: the demo schema (envelope, entity payloads and
 * evidence sidecar), then the references between entities and the evidence
 * sidecar.
 *
 * @param {object} envelope
 * @param {{ exchangeSchema?: object }} [options]
 * @returns {{ entityCounts: Record<string, number>, evidenceCount: number }}
 */
export function validateExport(envelope, options = {}) {
  const exchangeSchema = options.exchangeSchema
    ?? JSON.parse(readFileSync(EXCHANGE_SCHEMA_PATH, 'utf8'));
  const envelopeErrors = schemaErrors(exchangeSchema, envelope);
  if (envelopeErrors.length > 0) {
    throw new InvalidExportError('the export envelope fails the demo exchange schema', envelopeErrors);
  }
  const entityErrors = [];
  const ids = new Map();
  for (const type of ENTITY_TYPES) {
    envelope.entities[type].forEach((entity, index) => {
      const key = `${type}|${entity.id}`;
      if (ids.has(key)) entityErrors.push(`$.entities.${type}[${index}]: duplicate id ${entity.id}`);
      ids.set(key, entity);
    });
  }
  if (entityErrors.length > 0) {
    throw new InvalidExportError('the export has duplicate entity ids', entityErrors);
  }
  const has = (type, id) => ids.has(`${type}|${id}`);
  const referenceErrors = [];
  for (const entity of envelope.entities.ItemConfiguration) {
    for (const field of ['parent_item_id', 'child_item_id']) {
      if (!has('ProductionItem', entity[field])) {
        referenceErrors.push(`ItemConfiguration ${entity.id}: ${field} ${entity[field]} is not an exported ProductionItem`);
      }
    }
  }
  for (const entity of envelope.entities.ProductionItem) {
    if (entity.document_id !== undefined && !has('ItemDocument', entity.document_id)) {
      referenceErrors.push(`ProductionItem ${entity.id}: document_id ${entity.document_id} is not an exported ItemDocument`);
    }
    if (entity.item_group_id !== undefined && !has('ItemGroup', entity.item_group_id)) {
      referenceErrors.push(`ProductionItem ${entity.id}: item_group_id ${entity.item_group_id} is not an exported ItemGroup`);
    }
  }
  const covered = new Set();
  for (const row of envelope.evidence) {
    const key = `${row.entity}|${row.id}`;
    if (!ids.has(key)) referenceErrors.push(`evidence for ${key} names no exported entity`);
    if (covered.has(key)) referenceErrors.push(`evidence for ${key} is listed more than once`);
    covered.add(key);
  }
  for (const key of ids.keys()) {
    if (!covered.has(key)) referenceErrors.push(`${key} has no evidence entry`);
  }
  if (referenceErrors.length > 0) {
    throw new InvalidExportError('the export references are inconsistent', referenceErrors);
  }
  return {
    entityCounts: Object.fromEntries(ENTITY_TYPES.map((type) => [type, envelope.entities[type].length])),
    evidenceCount: envelope.evidence.length,
  };
}

let relateReady = null;

/**
 * Run Stage 1 for one organization dataset.
 *
 * @param {{ datasetId: string, catalogPath?: string,
 *   verifyUpstream?: boolean | { url?: string, sha256?: string, fetchImpl?: typeof fetch } }} options
 *   `verifyUpstream` fetches the pinned upstream schema at run time and
 *   validates every entity against it; any failure throws before checks run.
 */
export async function runStage1(options) {
  const { entry, files } = resolveDataset(options.datasetId, { catalogPath: options.catalogPath });
  const envelope = JSON.parse(files.export.bytes.toString('utf8'));
  const validation = validateExport(envelope);
  let upstreamSchema = null;
  if (options.verifyUpstream) {
    if (envelope.lplm.pin.commit !== UPSTREAM_PIN.commit || envelope.lplm.pin.sha256 !== UPSTREAM_PIN.sha256) {
      throw new DigestError('digest mismatch: the export names a different upstream schema pin than the pinned one');
    }
    const fetched = await fetchUpstreamSchema(options.verifyUpstream === true ? {} : options.verifyUpstream);
    const upstreamErrors = upstreamEntityErrors(envelope.entities, fetched.definitions);
    if (upstreamErrors.length > 0) {
      throw new InvalidExportError('an entity fails the upstream lplm-schema.json definitions', upstreamErrors);
    }
    upstreamSchema = { commit: UPSTREAM_PIN.commit, sha256: fetched.sha256, url: fetched.url };
  }
  for (const kind of ['graph', 'partSources']) {
    if (envelope.source[kind].sha256 !== files[kind].sha256) {
      throw new DigestError(`digest mismatch: the export was made from a different ${kind} (${envelope.source[kind].sha256}) than the retrieved ${files[kind].path} (${files[kind].sha256})`);
    }
  }
  if (envelope.dataset !== entry.id || envelope.organization.id !== entry.organization.id) {
    throw new InvalidExportError('the export does not belong to this catalog entry', [
      `export ${envelope.dataset}/${envelope.organization.id}, catalog ${entry.id}/${entry.organization.id}`,
    ]);
  }

  const seed = JSON.parse(files.graph.bytes.toString('utf8'));
  const partSources = JSON.parse(files.partSources.bytes.toString('utf8'));
  if (partSources.format !== PART_SOURCES_FORMAT) {
    throw new Error(`${files.partSources.path} is not a ${PART_SOURCES_FORMAT} document`);
  }
  const ontology = readFileSync(ONTOLOGY_PATH, 'utf8');
  const checks = Object.fromEntries(INTENT_FILES.map((file) => [
    file, JSON.parse(readFileSync(join(CHECKS_DIR, file), 'utf8')),
  ]));
  const engine = await loadOntographia(readFileSync(ONTOGRAPHIA_WASM));
  relateReady ??= initRelate({ module_or_path: readFileSync(RELATE_WASM) });
  await relateReady;
  const db = new RelateDb();
  loadSeed(db, buildSeedStatements(seed, parseRelationshipEndpoints(ontology)));
  const findings = collectFindings({
    engine, ontology, checks,
    seed: { bytes: files.graph.bytes.length, digest: `${SEED_FORMAT} sha256:${files.graph.sha256}` },
    sources: partSources.sources,
    execute(query, params) {
      const result = JSON.parse(db.execute(query, JSON.stringify(params)));
      if (result.error) throw new Error(result.error);
      return result.rows ?? [];
    },
  });
  return {
    dataset: entry.id,
    organization: entry.organization,
    title: entry.title,
    graph: { path: files.graph.path, sha256: files.graph.sha256 },
    partSources: { path: files.partSources.path, sha256: files.partSources.sha256 },
    export: {
      path: files.export.path, sha256: files.export.sha256,
      upstreamSchema, ...validation,
      notExported: envelope.notExported.map((item) => item.entity),
    },
    findings,
  };
}
