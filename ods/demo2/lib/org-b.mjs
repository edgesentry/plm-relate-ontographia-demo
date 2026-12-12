// Organization B for ODS Demo 2 Stage 2, derived deterministically from
// organization A's graph (the public FarmBot Genesis v1.7 documents).
//
// The data is simulated. Organization B stands for a second company that keeps
// its own copy of the same BOM and process documents, with a few deliberate,
// documented differences. It is not shipbuilding data and not an official
// FarmBot dataset. Every difference is listed in SIMULATED_CHANGES so the
// cross-organization findings can be traced back to the change that caused
// them.

/** The deliberate differences between organization A and organization B. */
export const SIMULATED_CHANGES = Object.freeze({
  // Part page quantities organization B records differently.
  quantities: Object.freeze([
    { part: 'part:Bearing', property: 'quantity_standard', value: 64 },
    { part: 'part:Bearing', property: 'quantity_xl', value: 64 },
    { part: 'part:Encoder Cable', property: 'quantity_xl', value: 6 },
    { part: 'part:Seed Bin', property: 'quantity_standard', value: 2 },
  ]),
  // Parts organization B lists under its own name and id. The mapping table
  // joins them; their names differ, so a name match would miss them.
  renames: Object.freeze([
    { part: 'part:Camera', id: 'part:Camera Module', name: 'Camera Module' },
    { part: 'part:Seed Bin', id: 'part:Seed Container', name: 'Seed Container' },
  ]),
  // Assembly-chapter usage lines organization B does not have. Each removal
  // makes an absence rule fire in organization B only.
  removedAssemblyUsages: Object.freeze([
    'part:Cross-Slide Plate',
    'part:Power Supply Cable',
    'part:Pulley',
    'part:Seed Trough Holder Mount',
  ]),
  // A part both organizations list with the same id and name but that the
  // mapping table leaves out. It must be reported as unmapped, never joined.
  unmapped: Object.freeze(['part:Supergland']),
});

const byKey = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/**
 * Derive organization B's graph and part page paths from organization A's.
 * Input objects are not modified.
 *
 * @param {{ nodes: Array<{ id: string, labels: string[], properties: Record<string, unknown> }>,
 *           edges: Array<{ from: string, to: string, type: string }> }} seedA
 * @param {{ format: string, sources: Record<string, string> }} partSourcesA
 */
export function deriveOrgB(seedA, partSourcesA) {
  const nodes = structuredClone(seedA.nodes);
  let edges = structuredClone(seedA.edges);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const need = (id) => {
    const node = byId.get(id);
    if (!node || !node.labels.includes('Part')) throw new Error('organization A has no part ' + id);
    return node;
  };

  for (const change of SIMULATED_CHANGES.quantities) {
    const node = need(change.part);
    if (node.properties[change.property] === change.value) {
      throw new Error(change.part + ' ' + change.property + ' already is ' + change.value);
    }
    node.properties[change.property] = change.value;
  }

  const removed = new Set();
  for (const part of SIMULATED_CHANGES.removedAssemblyUsages) {
    need(part);
    const usages = edges.filter((edge) => edge.type === 'USES_ITEM' && edge.to === part).map((edge) => edge.from);
    let count = 0;
    for (const usage of usages) {
      const parent = edges.find((edge) => edge.type === 'HAS_USAGE' && edge.to === usage);
      if (!parent || !byId.get(parent.from)?.labels.includes('AssemblyChapter')) continue;
      removed.add(usage);
      const chapter = byId.get(parent.from);
      if (Number.isInteger(chapter.properties.reference_count)) chapter.properties.reference_count -= 1;
      count += 1;
    }
    if (count === 0) throw new Error(part + ' has no assembly-chapter usage to remove');
  }
  edges = edges.filter((edge) => !removed.has(edge.from) && !removed.has(edge.to));
  const keptNodes = nodes.filter((node) => !removed.has(node.id));

  const sources = { ...partSourcesA.sources };
  const renamed = new Map();
  for (const rename of SIMULATED_CHANGES.renames) {
    const node = need(rename.part);
    if (byId.has(rename.id)) throw new Error('organization A already has ' + rename.id);
    if (typeof sources[rename.part] !== 'string') throw new Error(rename.part + ' has no part page path');
    renamed.set(rename.part, rename.id);
    node.id = rename.id;
    node.properties.name = rename.name;
    sources[rename.id] = sources[rename.part];
    delete sources[rename.part];
  }
  for (const edge of edges) {
    edge.from = renamed.get(edge.from) ?? edge.from;
    edge.to = renamed.get(edge.to) ?? edge.to;
  }
  for (const part of SIMULATED_CHANGES.unmapped) need(part);

  const sortedSources = Object.fromEntries(Object.entries(sources).sort(([a], [b]) => byKey(a, b)));
  return {
    seed: { nodes: keptNodes, edges },
    partSources: { format: partSourcesA.format, sources: sortedSources },
  };
}

/**
 * The explicit part-ID mapping table between organization A (AS-IS) and
 * organization B (TO-BE): one entry per line, every part of organization A
 * except the deliberately unmapped ones, joined through a shared standard id.
 *
 * @param {{ nodes: Array<{ id: string, labels: string[], properties: Record<string, unknown> }> }} seedA
 */
export function buildMappingText(seedA) {
  const renames = new Map(SIMULATED_CHANGES.renames.map((rename) => [rename.part, rename.id]));
  const skip = new Set(SIMULATED_CHANGES.unmapped);
  const entries = seedA.nodes
    .filter((node) => node.labels.includes('Part') && !skip.has(node.id))
    .map((node) => ({
      asIs: node.id,
      standard: 'std:' + String(node.properties.slug),
      toBe: renames.get(node.id) ?? node.id,
    }))
    .sort((left, right) => byKey(left.asIs, right.asIs));
  const header = {
    format: 'ods-demo2-part-mapping-v1',
    description: 'Explicit part-ID mapping, AS-IS (organization A) -> standard -> TO-BE (organization B). '
      + 'Simulated from the public FarmBot Genesis v1.7 documents; not shipbuilding data. '
      + 'Parts without an entry are reported as unmapped.',
    asIs: { dataset: 'org-a-farmbot', organization: 'org-a' },
    toBe: { dataset: 'org-b-farmbot', organization: 'org-b' },
  };
  const lines = ['{'];
  for (const [key, value] of Object.entries(header)) lines.push('  ' + JSON.stringify(key) + ': ' + JSON.stringify(value) + ',');
  lines.push('  "entries": [');
  entries.forEach((entry, index) => {
    lines.push('    ' + JSON.stringify(entry) + (index === entries.length - 1 ? '' : ','));
  });
  lines.push('  ]', '}');
  return lines.join('\n') + '\n';
}
