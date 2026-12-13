// Browser- and Node-safe core for ODS Demo 2 Stage 2: explicit part-ID mapping
// and derived cross-organization graph construction.
//
// No Node built-in imports: hashing is left to callers (Node uses node:crypto,
// browser uses Web Crypto) so CLI and /ods/ share one deterministic implementation.

import { canonicalJson } from '../../../src/farmbot/agent/canonical.mjs';

export const MAPPING_FORMAT = 'ods-demo2-part-mapping-v1';
export const DERIVED_FORMAT = 'ods-demo2-derived-graph-v1';
/** Absence rules: run per organization, compared here through the mapping. */
export const ABSENCE_RULES = Object.freeze(['R3', 'R4', 'R7', 'R8']);
/** Rules reported per organization only. R6 infers parts from normalized
 * names, so it is never carried across organizations. */
export const PER_ORGANIZATION_ONLY_RULES = Object.freeze(['R1', 'R2', 'R5', 'R6', 'R9']);
export const VARIANTS = Object.freeze(['standard', 'xl']);
/** A standard id is used inside derived node ids, so it may not carry '#' or '::'. */
const STANDARD_ID = /^std:[a-z0-9][a-z0-9._-]*$/;

/** The mapping table is malformed, conflicting, duplicated or ambiguous. */
export class MappingError extends Error {
  /** @param {string} message @param {string[]} [errors] */
  constructor(message, errors = []) {
    super(
      errors.length
        ? message +
            ': ' +
            errors.slice(0, 5).join('; ') +
            (errors.length > 5 ? ' (+' + (errors.length - 5) + ' more)' : '')
        : message,
    );
    this.errors = errors;
  }
}

/** A mapped part does not exist in its organization's graph. */
export class UnresolvedPartError extends Error {}

const byKey = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * Parse and check a mapping table. Each entry must sit on its own line so the
 * line can be cited as evidence.
 *
 * @param {string} text
 * @returns {{ asIs: { dataset: string, organization: string }, toBe: { dataset: string, organization: string },
 *   entries: Array<{ asIs: string, standard: string, toBe: string, line: number }> }}
 */
export function parseMapping(text) {
  let document;
  try {
    document = JSON.parse(text);
  } catch (error) {
    throw new MappingError('the mapping table is not JSON: ' + error.message);
  }
  if (document?.format !== MAPPING_FORMAT || !Array.isArray(document.entries)) {
    throw new MappingError('the mapping table is not an ' + MAPPING_FORMAT + ' document');
  }
  for (const side of ['asIs', 'toBe']) {
    if (
      typeof document[side]?.dataset !== 'string' ||
      typeof document[side]?.organization !== 'string'
    ) {
      throw new MappingError('the mapping table names no ' + side + ' dataset and organization');
    }
  }
  const shapeErrors = [];
  document.entries.forEach((entry, index) => {
    const keys = entry && typeof entry === 'object' ? Object.keys(entry).sort() : [];
    if (
      keys.join(',') !== 'asIs,standard,toBe' ||
      !['asIs', 'standard', 'toBe'].every(
        (key) => typeof entry[key] === 'string' && entry[key].length > 0,
      )
    ) {
      shapeErrors.push(
        'entries[' + index + '] must have exactly the non-empty strings asIs, standard, toBe',
      );
    }
  });
  document.entries.forEach((entry, index) => {
    if (shapeErrors.length === 0 && !STANDARD_ID.test(entry.standard)) {
      shapeErrors.push(
        'entries[' +
          index +
          '] standard ' +
          JSON.stringify(entry.standard) +
          ' must match ' +
          STANDARD_ID,
      );
    }
  });
  if (shapeErrors.length) {
    throw new MappingError('the mapping table has malformed entries', shapeErrors);
  }

  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === '"entries": [');
  const located = [];
  if (start >= 0) {
    for (let index = start + 1; index < lines.length; index += 1) {
      const trimmed = lines[index].trim().replace(/,$/, '');
      if (trimmed.startsWith(']')) break;
      if (!trimmed.startsWith('{')) continue;
      try {
        located.push({ ...JSON.parse(trimmed), line: index + 1 });
      } catch {
        break;
      }
    }
  }
  const same =
    located.length === document.entries.length &&
    located.every((entry, index) => {
      const original = document.entries[index];
      return (
        entry.asIs === original.asIs &&
        entry.standard === original.standard &&
        entry.toBe === original.toBe
      );
    });
  if (!same) {
    throw new MappingError('the mapping table must list one entry per line under "entries": [');
  }

  const errors = [];
  for (const [field, word] of [
    ['asIs', 'AS-IS'],
    ['toBe', 'TO-BE'],
    ['standard', 'standard'],
  ]) {
    const seen = new Map();
    for (const entry of located) {
      const previous = seen.get(entry[field]);
      if (previous) {
        const identical =
          previous.asIs === entry.asIs &&
          previous.standard === entry.standard &&
          previous.toBe === entry.toBe;
        if (identical) {
          if (field === 'asIs') {
            errors.push(
              'duplicate entry for ' +
                entry.asIs +
                ' on lines ' +
                previous.line +
                ' and ' +
                entry.line,
            );
          }
        } else if (field === 'asIs') {
          errors.push(
            'conflicting entries for AS-IS ' +
              entry.asIs +
              ' on lines ' +
              previous.line +
              ' and ' +
              entry.line,
          );
        } else {
          errors.push(
            'ambiguous ' +
              word +
              ' ' +
              entry[field] +
              ' on lines ' +
              previous.line +
              ' and ' +
              entry.line,
          );
        }
      } else {
        seen.set(entry[field], entry);
      }
    }
  }
  if (errors.length) {
    throw new MappingError('the mapping table is conflicting or ambiguous', errors);
  }
  return { asIs: document.asIs, toBe: document.toBe, entries: located };
}

/** @param {string} organization @param {string} id */
export function namespaced(organization, id) {
  return organization + '::' + id;
}

/** @param {string} text */
function slug(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * The part ids each absence rule reports in one organization.
 *
 * @param {{ findings: Array<{ rule: string, id: string, evidence: Array<{ role: string, nodeId: string }> }> }} findings
 */
export function absenceParts(findings) {
  const result = new Map(ABSENCE_RULES.map((rule) => [rule, new Map()]));
  for (const finding of findings.findings) {
    if (!result.has(finding.rule)) continue;
    const parts = [
      ...new Set(finding.evidence.filter((row) => row.role === 'part').map((row) => row.nodeId)),
    ];
    if (parts.length !== 1) throw new Error('finding ' + finding.id + ' does not name exactly one part');
    if (result.get(finding.rule).has(parts[0])) {
      throw new Error('rule ' + finding.rule + ' reports part ' + parts[0] + ' more than once');
    }
    result.get(finding.rule).set(parts[0], finding);
  }
  return result;
}

/**
 * Build the derived cross-organization graph, canonical JSON text, and discrepancy list.
 * Pure: inputs are read, never modified.
 *
 * @param {{ mapping: { path: string, sha256: string, entries: Array<{ asIs: string, standard: string, toBe: string, line: number }> },
 *   asIs: any, toBe: any, createUnresolvedError?: (msg: string) => Error }} input
 */
export function buildDerivedGraphData(input) {
  const { mapping, asIs, toBe, createUnresolvedError = (msg) => new UnresolvedPartError(msg) } =
    input;
  if (asIs.id === toBe.id) {
    throw new MappingError('both sides of the mapping are organization ' + asIs.id);
  }
  for (const org of [asIs, toBe]) {
    if (!/^[a-z0-9-]+$/.test(org.id)) {
      throw new Error('organization id ' + org.id + ' cannot be a namespace');
    }
  }
  const unresolved = [];
  for (const entry of mapping.entries) {
    if (!asIs.parts.has(entry.asIs)) {
      unresolved.push('line ' + entry.line + ': AS-IS ' + entry.asIs + ' is not a part of ' + asIs.id);
    }
    if (!toBe.parts.has(entry.toBe)) {
      unresolved.push('line ' + entry.line + ': TO-BE ' + entry.toBe + ' is not a part of ' + toBe.id);
    }
  }
  if (unresolved.length) {
    throw createUnresolvedError(
      'unresolved: mapping entries name parts that do not exist: ' +
        unresolved.slice(0, 5).join('; ') +
        (unresolved.length > 5 ? ' (+' + (unresolved.length - 5) + ' more)' : ''),
    );
  }

  const nodes = new Map();
  const edges = [];
  const addNode = (id, labels, properties) => {
    if (nodes.has(id)) throw new Error('derived graph node id collision: ' + id);
    nodes.set(id, { id, labels, properties });
  };
  for (const org of [asIs, toBe]) {
    for (const [id, part] of [...org.parts].sort(([a], [b]) => byKey(a, b))) {
      addNode(namespaced(org.id, id), ['OrganizationPart'], {
        organization: org.id,
        sourceId: id,
        name: part.name,
        quantity_standard: part.quantity_standard ?? null,
        quantity_xl: part.quantity_xl ?? null,
        sourceFile: org.sources[id] ?? null,
      });
    }
  }
  const absences = { [asIs.id]: absenceParts(asIs.findings), [toBe.id]: absenceParts(toBe.findings) };
  const discrepancies = [];
  const partEvidence = (org, id) => ({
    organization: org.id,
    role: 'part',
    nodeId: namespaced(org.id, id),
    sourceFile: org.sources[id] ?? null,
    line: null,
    facts: { name: org.parts.get(id).name, sourceId: id },
  });
  const queriesFor = (list, org) => list.map((query) => ({ organization: org.id, ...query }));

  for (const entry of mapping.entries) {
    const mappingId = 'mapping:' + entry.standard;
    addNode(mappingId, ['PartMapping'], {
      asIs: entry.asIs,
      standard: entry.standard,
      toBe: entry.toBe,
      line: entry.line,
    });
    edges.push({ from: mappingId, to: namespaced(asIs.id, entry.asIs), type: 'MAPS_AS_IS' });
    edges.push({ from: mappingId, to: namespaced(toBe.id, entry.toBe), type: 'MAPS_TO_BE' });
    const mappingEvidence = {
      organization: null,
      role: 'mapping-entry',
      nodeId: mappingId,
      sourceFile: mapping.path,
      line: entry.line,
      facts: { asIs: entry.asIs, standard: entry.standard, toBe: entry.toBe },
    };
    const left = asIs.parts.get(entry.asIs);
    const right = toBe.parts.get(entry.toBe);
    for (const variant of VARIANTS) {
      const a = left['quantity_' + variant];
      const b = right['quantity_' + variant];
      if (typeof a !== 'number' || typeof b !== 'number' || a === b) continue;
      const id = 'quantitydifference:' + entry.standard + '#' + variant;
      addNode(id, ['QuantityDifference', 'CrossOrganizationComparison'], {
        variant,
        asIsQuantity: a,
        toBeQuantity: b,
        difference: b - a,
      });
      edges.push({ from: id, to: mappingId, type: 'COMPARES_MAPPING' });
      discrepancies.push({
        id: 'X-QTY-' + slug(entry.standard.replace(/^std:/, '')) + '-' + variant,
        kind: 'QuantityDifference',
        rule: null,
        nodeId: id,
        facts: { variant, [asIs.id]: a, [toBe.id]: b, difference: b - a },
        text:
          entry.asIs +
          ' (' +
          asIs.id +
          ') gives ' +
          a +
          ' for ' +
          variant +
          '; mapped ' +
          entry.toBe +
          ' (' +
          toBe.id +
          ') gives ' +
          b +
          '. The documents disagree; this tool does not decide which count is intended.',
        evidence: [mappingEvidence, partEvidence(asIs, entry.asIs), partEvidence(toBe, entry.toBe)],
        queries: [...queriesFor([asIs.partsQuery], asIs), ...queriesFor([toBe.partsQuery], toBe)],
      });
    }
    for (const rule of ABSENCE_RULES) {
      const inA = absences[asIs.id].get(rule).get(entry.asIs);
      const inB = absences[toBe.id].get(rule).get(entry.toBe);
      if (Boolean(inA) === Boolean(inB)) continue;
      const [present, absent, finding, presentPart, absentPart] = inA
        ? [asIs, toBe, inA, entry.asIs, entry.toBe]
        : [toBe, asIs, inB, entry.toBe, entry.asIs];
      const id = 'absencedifference:' + rule + '#' + entry.standard;
      addNode(id, ['AbsenceDifference', 'CrossOrganizationComparison'], {
        rule,
        presentIn: present.id,
        absentIn: absent.id,
        finding: finding.id,
      });
      edges.push({ from: id, to: mappingId, type: 'COMPARES_MAPPING' });
      discrepancies.push({
        id: 'X-ABS-' + rule + '-' + slug(entry.standard.replace(/^std:/, '')),
        kind: 'AbsenceDifference',
        rule,
        nodeId: id,
        facts: { presentIn: present.id, absentIn: absent.id, finding: finding.id },
        text:
          rule +
          ' reports ' +
          presentPart +
          ' in ' +
          present.id +
          ' but not mapped ' +
          absentPart +
          ' in ' +
          absent.id +
          ". The organizations' documents disagree; this tool does not decide which is correct.",
        evidence: [
          mappingEvidence,
          ...finding.evidence.map((row) => ({
            organization: present.id,
            role: row.role,
            nodeId: namespaced(present.id, row.nodeId),
            sourceFile: row.sourceFile,
            line: row.line,
            facts: row.facts ?? {},
          })),
          partEvidence(absent, absentPart),
        ],
        queries: [
          ...queriesFor(present.ruleQueries[rule], present),
          ...queriesFor(absent.ruleQueries[rule], absent),
        ],
      });
    }
  }
  const mappedSides = {
    [asIs.id]: new Set(mapping.entries.map((entry) => entry.asIs)),
    [toBe.id]: new Set(mapping.entries.map((entry) => entry.toBe)),
  };
  for (const org of [asIs, toBe]) {
    for (const id of [...org.parts.keys()].sort(byKey)) {
      if (mappedSides[org.id].has(id)) continue;
      const nodeId = 'unmapped:' + namespaced(org.id, id);
      addNode(nodeId, ['UnmappedPart'], { organization: org.id, sourceId: id });
      edges.push({ from: nodeId, to: namespaced(org.id, id), type: 'UNMAPPED' });
      discrepancies.push({
        id: 'X-UNMAPPED-' + org.id + '-' + slug(id.replace(/^part:/, '')),
        kind: 'UnmappedPart',
        rule: null,
        nodeId,
        facts: { organization: org.id, sourceId: id },
        text:
          id +
          ' in ' +
          org.id +
          ' has no mapping entry, so it is not compared with any part of the other organization (no name matching).',
        evidence: [partEvidence(org, id)],
        queries: queriesFor([org.partsQuery], org),
      });
    }
  }
  const graph = {
    format: DERIVED_FORMAT,
    inputs: {
      mapping: { path: mapping.path, sha256: mapping.sha256 },
      [asIs.id]: { dataset: asIs.dataset, ...asIs.digests },
      [toBe.id]: { dataset: toBe.dataset, ...toBe.digests },
    },
    nodes: [...nodes.values()].sort((a, b) => byKey(a.id, b.id)),
    edges: edges.sort((a, b) =>
      byKey(a.from + '\u0000' + a.type + '\u0000' + a.to, b.from + '\u0000' + b.type + '\u0000' + b.to),
    ),
  };
  const text = canonicalJson(graph);
  return { graph, text, discrepancies: discrepancies.sort((a, b) => byKey(a.id, b.id)) };
}
