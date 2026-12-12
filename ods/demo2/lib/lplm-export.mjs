// Lean PLM style export of one organization's FarmBot graph.
//
// Input: the committed seed graph (farmbot.seed.json) and the part page paths
// (farmbot.part-sources.json). Output: the demo exchange envelope with Lean
// PLM BOM/BOP entity payloads and an evidence sidecar entry per entity.
//
// Mapping (constructed by this demo, not official FarmBot or Lean PLM labels):
// - Part -> ProductionItem (classification "part"), grouped by BOM category.
// - AssemblyChapter -> ProductionItem (constructed EBOM grouping).
// - PreAssembly / Kit / Bag / Carton -> ProductionItem (constructed MBOM
//   grouping).
// - A usage line inside a grouping that resolves to an item ->
//   ItemConfiguration (parent grouping, child item, quantity when stated).
// - A part page or grouping page -> ItemDocument.
// - AssemblyChapter and PreAssembly -> ProductionProcess as document-structure
//   containers. The source documents give no factory routing, so no
//   ProductionStep (and no step order) is exported.
// Usage lines that resolve to no item are left out here; the document
// mismatch checks report them.

const UPSTREAM_REPOSITORY = 'https://github.com/FarmBot-Docs/farmbot-genesis';
const MBOM_LABELS = ['PreAssembly', 'Kit', 'Bag', 'Carton'];

/** @param {string} commit @param {string} path @param {number | null} line */
export function evidenceUri(commit, path, line) {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `${UPSTREAM_REPOSITORY}/blob/${commit}/${encoded}${line ? `#L${line}` : ''}`;
}

/** @param {{ labels: string[] }} node */
function groupingKind(node) {
  if (node.labels.includes('AssemblyChapter')) return 'AssemblyChapter';
  return MBOM_LABELS.find((label) => node.labels.includes(label)) ?? null;
}

const byId = (left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

/**
 * Build the exchange envelope.
 *
 * @param {{
 *   seed: { nodes: Array<{ id: string, labels: string[], properties: Record<string, unknown> }>,
 *           edges: Array<{ from: string, to: string, type: string }> },
 *   partSources: { sources: Record<string, string> },
 *   dataset: string,
 *   organization: { id: string, name: string },
 *   source: { graph: { path: string, sha256: string },
 *             partSources: { path: string, sha256: string } },
 *   lplmDefinitions: { path: string, sha256: string },
 *   upstreamCommit: string,
 * }} input
 */
export function buildExport(input) {
  const { seed, partSources, upstreamCommit } = input;
  const nodes = new Map(seed.nodes.map((node) => [node.id, node]));
  const nodeAt = (id, edgeType) => {
    const node = nodes.get(id);
    if (!node) throw new Error('the graph has a ' + edgeType + ' edge to missing node ' + id);
    return node;
  };
  const outgoing = (from, type) => seed.edges
    .filter((edge) => edge.from === from && edge.type === type)
    .map((edge) => edge.to);
  const items = [];
  const groups = new Map();
  const configurations = [];
  const documents = [];
  const processes = [];
  const evidence = [];
  const addEvidence = (entity, id, nodeId, sourceFile, line, history = []) => {
    evidence.push({
      entity, id, nodeId, sourceFile, line,
      evidenceUri: evidenceUri(upstreamCommit, sourceFile, line), history,
    });
  };
  const addDocument = (itemId, path) => {
    const id = `document:${path}#${itemId}`;
    documents.push({
      id, production_item_id: itemId, name: path,
      file_ref: evidenceUri(upstreamCommit, path, null),
    });
    addEvidence('ItemDocument', id, itemId, path, null);
    return id;
  };

  const changes = new Map();
  for (const edge of seed.edges) {
    if (edge.type !== 'AFFECTS_PART') continue;
    const change = nodeAt(edge.from, 'AFFECTS_PART');
    const path = String(change.properties.path);
    const line = Number.isInteger(change.properties.line) ? change.properties.line : null;
    const list = changes.get(edge.to) ?? [];
    list.push({
      nodeId: change.id, sourceFile: path, line,
      evidenceUri: evidenceUri(upstreamCommit, path, line),
      section: String(change.properties.section ?? ''),
    });
    changes.set(edge.to, list);
  }

  for (const node of seed.nodes) {
    if (node.labels.includes('Part')) {
      const category = outgoing(node.id, 'IN_CATEGORY')[0];
      const item = { id: node.id, name: String(node.properties.name), classification: 'part' };
      if (category) {
        const groupId = `itemgroup:${category}`;
        item.item_group_id = groupId;
        const categoryNode = nodeAt(category, 'IN_CATEGORY');
        if (!groups.has(groupId)) {
          groups.set(groupId, {
            id: groupId, name: String(categoryNode.properties.title),
            classification: 'bom-category',
          });
          addEvidence('ItemGroup', groupId, category, String(categoryNode.properties.path), null);
        }
      }
      const path = partSources.sources[node.id];
      if (path) item.document_id = addDocument(node.id, path);
      items.push(item);
      const history = (changes.get(node.id) ?? []).sort((a, b) => byId({ id: a.nodeId }, { id: b.nodeId }));
      if (!path) throw new Error('part ' + node.id + ' has no part page path');
      addEvidence('ProductionItem', node.id, node.id, path, null, history);
      continue;
    }
    const kind = groupingKind(node);
    if (kind === null) continue;
    const view = kind === 'AssemblyChapter' ? 'ebom' : 'mbom';
    const path = String(node.properties.path);
    const item = {
      id: node.id, name: String(node.properties.title), classification: `constructed-${view}:${kind}`,
    };
    item.document_id = addDocument(node.id, path);
    items.push(item);
    addEvidence('ProductionItem', node.id, node.id, path, null);
    if (kind === 'AssemblyChapter' || kind === 'PreAssembly') {
      const processId = `process:${node.id}`;
      processes.push({
        id: processId, name: String(node.properties.title),
        classification: 'document-structure-container',
        note: `Grouping ${node.id} as written in the source document; not a factory routing.`,
      });
      addEvidence('ProductionProcess', processId, node.id, path, null);
    }
    for (const usageId of outgoing(node.id, 'HAS_USAGE')) {
      const usage = nodeAt(usageId, 'HAS_USAGE');
      for (const child of outgoing(usageId, 'USES_ITEM')) {
        if (!nodes.get(child)?.labels.includes('Item')) continue;
        const configuration = {
          id: `configuration:${usageId}->${child}`, parent_item_id: node.id, child_item_id: child,
          name: String(usage.properties.display_name ?? ''),
        };
        if (typeof usage.properties.quantity === 'number') {
          configuration.quantity = usage.properties.quantity;
        }
        if (typeof usage.properties.unit === 'string') configuration.unit = usage.properties.unit;
        configurations.push(configuration);
        const line = Number.isInteger(usage.properties.line_number)
          ? usage.properties.line_number : null;
        addEvidence('ItemConfiguration', configuration.id, usageId, path, line);
      }
    }
  }
  return {
    format: 'ods-demo2-lplm-exchange-v1',
    dataset: input.dataset,
    organization: input.organization,
    source: { ...input.source, upstream: { repository: UPSTREAM_REPOSITORY, commit: upstreamCommit } },
    lplm: { definitions: input.lplmDefinitions, schemaVersion: 'v1.1-draft' },
    entities: {
      ItemConfiguration: configurations.sort(byId),
      ItemDocument: documents.sort(byId),
      ItemGroup: [...groups.values()].sort(byId),
      ProductionItem: items.sort(byId),
      ProductionProcess: processes.sort(byId),
    },
    notExported: [{
      entity: 'ProductionStep',
      reason: 'The source documents describe assembly chapters and pre-assemblies as document '
        + 'structure, not factory routings, so step order is not available and is not invented.',
    }],
    evidence: evidence.sort((a, b) => byId(
      { id: `${a.entity}|${a.id}` }, { id: `${b.entity}|${b.id}` },
    )),
  };
}
