// ODS Demo 2 Stage 2: Node wrapper over the browser-safe cross-org core.

import {
  ABSENCE_RULES,
  buildDerivedGraphData,
  DERIVED_FORMAT,
  MAPPING_FORMAT,
  MappingError,
  namespaced,
  parseMapping,
  PER_ORGANIZATION_ONLY_RULES,
  VARIANTS,
  absenceParts,
} from './cross-org-core.mjs';
import { sha256, UnresolvedError } from './run.mjs';

export {
  ABSENCE_RULES,
  absenceParts,
  DERIVED_FORMAT,
  MAPPING_FORMAT,
  MappingError,
  namespaced,
  parseMapping,
  PER_ORGANIZATION_ONLY_RULES,
  VARIANTS,
};

/**
 * Build the derived cross-organization graph and the discrepancy list.
 * Pure: inputs are read, never modified.
 *
 * @param {{ mapping: { path: string, sha256: string, entries: Array<{ asIs: string, standard: string, toBe: string, line: number }> },
 *   asIs: any, toBe: any }} input
 */
export function buildDerivedGraph(input) {
  const { graph, text, discrepancies } = buildDerivedGraphData({
    ...input,
    createUnresolvedError: (msg) => new UnresolvedError(msg),
  });
  return { graph, text, sha256: sha256(text), discrepancies };
}
