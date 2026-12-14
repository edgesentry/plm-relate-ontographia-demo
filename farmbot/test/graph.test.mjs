import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { parse, stringify } from 'yaml';
import {
  buildFullGraph,
  digestBytes,
  loadOntology,
  PRODUCT_VARIANTS,
  readExtract,
  scopeGraphToPart,
  serializeSeed,
  sidecarText,
  validateSeed,
} from '../scripts/graph.mjs';
import { materialKey, materialNodeId } from '../../src/farmbot/materials.mjs';
import { CHANGE_LOG_PATH } from '../scripts/lib/change-log.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const EXTRACT = resolve(ROOT, 'farmbot/scripts/extract.mjs');
const GRAPH = resolve(ROOT, 'farmbot/scripts/graph.mjs');
const ONTOLOGY_PATH = resolve(ROOT, 'farmbot/ontology/farmbot.linkml.yaml');
const COMMITTED_SEED = resolve(ROOT, 'farmbot/dist/farmbot.seed.json');
const COMMITTED_DIGEST = `${COMMITTED_SEED}.sha256`;

const temporaryDirectories = [];

function tempDir(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Build the extract into a private directory. FarmBot tests write their
// extract into a temp directory of their own; the committed farmbot/dist
// tree is only a read-only source of expected bytes. This file must not
// open farmbot/dist/farmbot.duckdb.
const PRIVATE_DIRECTORY = tempDir('farmbot-graph-extract-');
const built = spawnSync(
  process.execPath,
  [EXTRACT, '--out', PRIVATE_DIRECTORY],
  { cwd: ROOT, encoding: 'utf8' },
);
assert.equal(
  built.status,
  0,
  `extract failed:\n${built.stderr}\n${built.stdout}`,
);
const EXTRACT_PATH = join(PRIVATE_DIRECTORY, 'farmbot.duckdb');

const ontology = loadOntology(ONTOLOGY_PATH);
const tables = await readExtract(EXTRACT_PATH);
const fullSeed = buildFullGraph(tables, ontology);
validateSeed(fullSeed, ontology);

function runGraph(args) {
  return spawnSync(process.execPath, [GRAPH, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

function countByPrimaryLabel(seed) {
  const counts = new Map();
  for (const node of seed.nodes) {
    const label = node.labels[0];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return counts;
}

function nodeIds(seed) {
  return new Set(seed.nodes.map((node) => node.id));
}

function edgeKeys(seed) {
  return new Set(
    seed.edges.map((edge) => `${edge.type}\u0000${edge.from}\u0000${edge.to}`),
  );
}

test('two runs produce byte-identical seeds and digests', () => {
  const first = tempDir('farmbot-graph-a-');
  const second = tempDir('farmbot-graph-b-');
  const args = ['--extract', EXTRACT_PATH, '--recipe', 'full'];
  const one = runGraph([...args, '--out', first]);
  assert.equal(one.status, 0, one.stderr);
  const two = runGraph([...args, '--out', second]);
  assert.equal(two.status, 0, two.stderr);

  const seedOne = readFileSync(join(first, 'farmbot.seed.json'));
  const seedTwo = readFileSync(join(second, 'farmbot.seed.json'));
  assert.ok(seedOne.equals(seedTwo), 'seed bytes differ between runs');

  const digestOne = readFileSync(join(first, 'farmbot.seed.json.sha256'), 'utf8');
  const digestTwo = readFileSync(join(second, 'farmbot.seed.json.sha256'), 'utf8');
  assert.equal(digestOne, digestTwo);
  assert.match(digestOne, /^farmbot-graph-v1 sha256:[0-9a-f]{64}\n$/);
  assert.equal(digestOne, sidecarText(seedOne));
});

test('the full graph has the counts the extract implies', () => {
  const counts = countByPrimaryLabel(fullSeed);
  assert.equal(counts.get('Part'), tables.part.length);
  assert.equal(counts.get('PartVariant'), tables.part_variant.length);
  assert.equal(counts.get('BomCategory'), tables.bom_category.length);
  assert.equal(counts.get('AssemblyChapter'), tables.assembly_page.length);
  assert.equal(counts.get('PreAssembly'), tables.preassembly_page.length);
  assert.equal(counts.get('ServiceProcedure'), tables.service_page.length);
  assert.equal(counts.get('DesignChange'), tables.change_note.length);
  assert.equal(
    counts.get('Usage'),
    tables.assembly_reference.length +
      tables.preassembly_reference.length +
      tables.packing_item.length +
      tables.service_reference.length,
  );
  assert.equal(
    fullSeed.nodes.filter((node) => node.labels.includes('QuantityDifference')).length,
    tables.quantity_difference.length,
  );
  assert.equal(counts.get('ProductVariant'), PRODUCT_VARIANTS.length);

  // The constructed SBOM view: one Material node per distinct normalization
  // key the part table documents, and nothing for the parts without one.
  const withMaterial = tables.part.filter((row) => row.material_raw !== null);
  const materialKeys = new Set(withMaterial.map((row) => materialKey(row.material_raw)));
  assert.equal(counts.get('Material'), materialKeys.size);
});

test('Material nodes and HAS_MATERIAL edges match the extract rows', () => {
  const withMaterial = tables.part.filter((row) => row.material_raw !== null);
  const keys = new Set(withMaterial.map((row) => materialKey(row.material_raw)));

  const materialNodes = fullSeed.nodes.filter((node) => node.labels[0] === 'Material');
  assert.deepEqual(
    materialNodes.map((node) => node.id).sort(),
    [...keys].map((key) => materialNodeId(key)).sort(),
  );
  // A Material node carries no properties: the raw string and the display
  // name stay on the part that documents them, and the key is the node id.
  for (const node of materialNodes) {
    assert.deepEqual(node.properties, {}, `${node.id} carries properties`);
  }

  const hasMaterial = fullSeed.edges.filter((edge) => edge.type === 'HAS_MATERIAL');
  assert.deepEqual(
    hasMaterial.map((edge) => `${edge.from}\u0000${edge.to}`).sort(),
    withMaterial
      .map(
        (row) => `part:${row.name}\u0000${materialNodeId(materialKey(row.material_raw))}`,
      )
      .sort(),
    'one HAS_MATERIAL edge per part page that documents a material',
  );

  // Every part node keeps its own raw string and the display name of its key.
  const partNodeById = new Map(
    fullSeed.nodes.filter((node) => node.labels[0] === 'Part').map((node) => [node.id, node]),
  );
  for (const row of withMaterial) {
    const node = partNodeById.get(`part:${row.name}`);
    assert.ok(node, `part:${row.name} is not a node`);
    assert.equal(node.properties.material_raw, row.material_raw);
    assert.equal(node.properties.material_name, row.material_name);
  }
  for (const row of tables.part.filter((entry) => entry.material_raw === null)) {
    const node = partNodeById.get(`part:${row.name}`);
    assert.ok(node, `part:${row.name} is not a node`);
    assert.equal('material_raw' in node.properties, false, `part:${row.name} gained a material`);
    assert.equal('material_name' in node.properties, false, `part:${row.name} gained a name`);
  }
});

function edgeSet(seed, type) {
  return new Set(
    seed.edges
      .filter((edge) => edge.type === type)
      .map((edge) => `${edge.from}\u0000${edge.to}`),
  );
}

test('DesignChange and service Usage counts equal the extract rows', () => {
  const usageById = new Map(
    fullSeed.nodes
      .filter((node) => node.labels[0] === 'Usage')
      .map((node) => [node.id, node]),
  );
  const serviceUsage = [...usageById.values()].filter(
    (node) => node.properties.source_kind === 'service',
  );
  assert.equal(serviceUsage.length, tables.service_reference.length);
  assert.equal(
    serviceUsage.filter((node) =>
      fullSeed.edges.some(
        (edge) => edge.type === 'USES_ITEM' && edge.from === node.id,
      ),
    ).length,
    tables.service_reference.filter((row) => row.resolved_part).length,
  );

  const affected = edgeSet(fullSeed, 'AFFECTS_PART');
  const expectedAffected = new Set();
  for (const link of tables.change_note_link) {
    if (!link.resolved_part) continue;
    expectedAffected.add(
      `designchange:${CHANGE_LOG_PATH}#${link.section}@${link.bullet}\u0000part:${link.resolved_part}`,
    );
  }
  assert.equal(affected.size, expectedAffected.size);
  assert.deepEqual([...affected].sort(), [...expectedAffected].sort());

  const changeNodes = fullSeed.nodes.filter(
    (node) => node.labels[0] === 'DesignChange',
  );
  assert.equal(changeNodes.length, tables.change_note.length);
  for (const node of changeNodes) {
    assert.equal(node.properties.path, CHANGE_LOG_PATH);
    assert.equal(typeof node.properties.line, 'number');
  }
});

test('service UnmatchedName nodes equal the unresolved service display names', () => {
  const serviceIds = new Set(
    fullSeed.nodes
      .filter((node) => node.labels[0] === 'ServiceProcedure')
      .map((node) => node.id),
  );
  const seenInService = new Map();
  for (const edge of fullSeed.edges) {
    if (edge.type !== 'SEEN_IN' || !serviceIds.has(edge.to)) continue;
    seenInService.set(edge.from, [...(seenInService.get(edge.from) ?? []), edge.to]);
  }
  const expectedNames = new Set(
    tables.service_reference
      .filter((row) => !row.resolved_part)
      .map((row) => row.display_name),
  );
  assert.equal(seenInService.size, expectedNames.size);
  for (const nodeId of seenInService.keys()) {
    const node = fullSeed.nodes.find((candidate) => candidate.id === nodeId);
    assert.ok(node, `${nodeId} is not a node`);
    assert.ok(node.labels.includes('UnmatchedName'), `${nodeId} is not an UnmatchedName`);
    assert.ok(expectedNames.has(node.properties.display_name));
  }
});

test('an unresolved service name merges into an existing UnmatchedName', () => {
  const unresolvedServiceNames = new Set(
    tables.service_reference
      .filter((row) => !row.resolved_part)
      .map((row) => row.display_name),
  );
  const target = [...tables.unmatched_name]
    .sort((left, right) =>
      left.display_name < right.display_name
        ? -1
        : left.display_name > right.display_name
          ? 1
          : 0,
    )
    .find((row) => !unresolvedServiceNames.has(row.display_name));
  assert.ok(target, 'the extract has no unmatched name without a service collision');

  const splitList = (value) =>
    value
      ? value
          .split(', ')
          .map((entry) => entry.trim())
          .filter(Boolean)
      : [];

  const existingCandidates = new Set(splitList(target.candidates));
  const candidatePart = [...tables.part]
    .map((part) => part.name)
    .sort()
    .find((name) => !existingCandidates.has(name));
  assert.ok(candidatePart, 'every part is already a candidate');

  const servicePage = [...tables.service_page]
    .map((page) => page.path)
    .sort()[0];
  assert.ok(servicePage, 'the extract has no service page');

  const injected = [
    {
      page_path: servicePage,
      line_number: 9001,
      occurrence: 0,
      display_name: target.display_name,
      normalized_name: target.normalized_name,
      resolved_part: null,
      match_method: 'unmatched',
      candidates: null,
    },
    {
      page_path: servicePage,
      line_number: 9002,
      occurrence: 1,
      display_name: target.display_name,
      normalized_name: target.normalized_name,
      resolved_part: null,
      match_method: 'ambiguous',
      candidates: candidatePart,
    },
  ];
  const fixture = {
    ...tables,
    service_reference: [...tables.service_reference, ...injected],
  };
  const seed = buildFullGraph(fixture, ontology);
  const id = `unmatched:${target.display_name}`;

  const matchingServiceRows = fixture.service_reference.filter(
    (row) => !row.resolved_part && row.display_name === target.display_name,
  );
  const nodesWithId = seed.nodes.filter((node) => node.id === id);
  assert.equal(nodesWithId.length, 1, `${id} is not exactly one node`);
  const node = nodesWithId[0];
  assert.ok(node.labels.includes('UnmatchedName'));

  assert.equal(
    node.properties.reference_count,
    target.reference_count + matchingServiceRows.length,
  );
  const expectedKinds = [
    ...new Set([...splitList(target.source_kinds), 'service']),
  ].sort();
  assert.equal(node.properties.source_kinds, expectedKinds.join(', '));
  assert.equal(
    node.properties.status,
    target.status === 'ambiguous' ||
      matchingServiceRows.some((row) => row.match_method === 'ambiguous')
      ? 'ambiguous'
      : 'unmatched',
  );

  const expectedPages = new Set([
    ...splitList(target.source_pages),
    ...matchingServiceRows.map((row) => row.page_path),
  ]);
  const structureIdByPath = new Map();
  for (const candidate of seed.nodes) {
    if (!candidate.labels.includes('Structure')) continue;
    if (candidate.properties.path === undefined) continue;
    structureIdByPath.set(candidate.properties.path, candidate.id);
  }
  const expectedSeenIn = [...expectedPages].map((page) => {
    const structure = structureIdByPath.get(page);
    assert.ok(structure, `page ${page} is not a Structure in the fixture`);
    return structure;
  });
  const seenIn = seed.edges
    .filter((edge) => edge.type === 'SEEN_IN' && edge.from === id)
    .map((edge) => edge.to)
    .sort();
  assert.deepEqual(seenIn, expectedSeenIn.sort());

  const expectedCandidates = new Set([
    ...splitList(target.candidates),
    ...matchingServiceRows.flatMap((row) => splitList(row.candidates)),
  ]);
  const candidateEdges = seed.edges
    .filter((edge) => edge.type === 'CANDIDATE' && edge.from === id)
    .map((edge) => edge.to)
    .sort();
  assert.deepEqual(
    candidateEdges,
    [...expectedCandidates].map((name) => `part:${name}`).sort(),
  );

  const nodeIds = new Set();
  for (const candidate of seed.nodes) {
    assert.ok(!nodeIds.has(candidate.id), `duplicate node id ${candidate.id}`);
    nodeIds.add(candidate.id);
  }
  const edgeKeys = new Set();
  for (const edge of seed.edges) {
    const key = `${edge.type}\u0000${edge.from}\u0000${edge.to}`;
    assert.ok(!edgeKeys.has(key), `duplicate edge ${key}`);
    edgeKeys.add(key);
  }

  const reversed = Object.fromEntries(
    Object.entries(fixture).map(([name, rows]) => [name, [...rows].reverse()]),
  );
  const shuffled = Object.fromEntries(
    Object.entries(fixture).map(([name, rows]) => [
      name,
      seededShuffle(rows, 20261116),
    ]),
  );
  const canonical = serializeSeed(seed);
  for (const [label, candidate] of [
    ['reversed', reversed],
    ['shuffled', shuffled],
  ]) {
    const candidateSeed = buildFullGraph(candidate, ontology);
    assert.ok(
      serializeSeed(candidateSeed).equals(canonical),
      `${label} input changed the seed bytes`,
    );
    assert.deepEqual(
      candidateSeed.nodes.find((candidateNode) => candidateNode.id === id),
      node,
    );
  }
});

// A deterministic shuffle (32-bit LCG seeded with a fixed value).
function seededShuffle(items, seedValue) {
  let seed = seedValue;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

test('the graph builder ignores input row order and emits no duplicate node or edge', () => {
  const shuffled = Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [
      name,
      seededShuffle(rows, 20261115),
    ]),
  );
  const shuffledSeed = buildFullGraph(shuffled, ontology);
  const canonical = serializeSeed(fullSeed);
  assert.ok(
    serializeSeed(shuffledSeed).equals(canonical),
    'a reshuffled extract must produce the same seed bytes',
  );
  assert.equal(digestBytes(serializeSeed(shuffledSeed)), digestBytes(canonical));

  const nodeIds = new Set();
  for (const node of fullSeed.nodes) {
    assert.ok(!nodeIds.has(node.id), `duplicate node id ${node.id}`);
    nodeIds.add(node.id);
  }
  const edgeKeys = new Set();
  for (const edge of fullSeed.edges) {
    const key = `${edge.type}\u0000${edge.from}\u0000${edge.to}`;
    assert.ok(!edgeKeys.has(key), `duplicate edge ${key}`);
    edgeKeys.add(key);
  }
});

test('every label and relationship type is declared and every ancestor label is present', () => {
  validateSeed(fullSeed, ontology);

  for (const node of fullSeed.nodes) {
    for (const label of node.labels) {
      assert.ok(ontology.classNames.has(label), `undeclared label ${label}`);
    }
    assert.deepEqual(node.labels, ontology.labelsFor(node.labels[0]));
  }
  for (const edge of fullSeed.edges) {
    assert.ok(
      ontology.relationships.has(edge.type),
      `undeclared relationship type ${edge.type}`,
    );
  }

  const part = fullSeed.nodes.find((node) => node.labels[0] === 'Part');
  assert.deepEqual(part.labels, ['Part', 'Item']);

  const preAssembly = fullSeed.nodes.find((node) => node.labels[0] === 'PreAssembly');
  assert.deepEqual(preAssembly.labels, [
    'PreAssembly',
    'ManufacturingContainer',
    'Item',
    'Structure',
  ]);

  const difference = fullSeed.nodes.find(
    (node) => node.labels[0] === 'QuantityDifference',
  );
  assert.deepEqual(difference.labels, [
    'QuantityDifference',
    'QuantityComparison',
    'Correspondence',
  ]);
});

test('the committed seed and digest match a fresh rebuild', () => {
  assert.ok(existsSync(COMMITTED_SEED), `${COMMITTED_SEED} is missing`);
  assert.ok(existsSync(COMMITTED_DIGEST), `${COMMITTED_DIGEST} is missing`);

  const fresh = serializeSeed(fullSeed);
  const committed = readFileSync(COMMITTED_SEED);
  assert.ok(
    committed.equals(fresh),
    'committed seed differs from a fresh rebuild; regenerate it with graph.mjs',
  );

  const committedDigest = readFileSync(COMMITTED_DIGEST, 'utf8');
  assert.equal(committedDigest, sidecarText(fresh));
  assert.equal(committedDigest, sidecarText(committed));
  assert.match(committedDigest, /^farmbot-graph-v1 sha256:[0-9a-f]{64}\n$/);
  assert.equal(
    committedDigest,
    `farmbot-graph-v1 sha256:${digestBytes(committed)}\n`,
  );
});

test('an undeclared label, property or relationship type cannot be emitted', () => {
  const withLabel = structuredClone(fullSeed);
  withLabel.nodes[0].labels = [...withLabel.nodes[0].labels, 'NotDeclared'];
  assert.throws(
    () => validateSeed(withLabel, ontology),
    /undeclared label NotDeclared/,
  );

  const withProperty = structuredClone(fullSeed);
  withProperty.nodes[0].properties.not_a_property = 'x';
  assert.throws(
    () => validateSeed(withProperty, ontology),
    /undeclared property not_a_property/,
  );

  const withType = structuredClone(fullSeed);
  withType.edges[0].type = 'NOT_DECLARED';
  assert.throws(
    () => validateSeed(withType, ontology),
    /undeclared relationship type NOT_DECLARED/,
  );

  const missingAncestor = structuredClone(fullSeed);
  const part = missingAncestor.nodes.find((node) => node.labels[0] === 'Part');
  part.labels = ['Part'];
  assert.throws(
    () => validateSeed(missingAncestor, ontology),
    /missing ancestor label Item/,
  );
});

test('the generator fails when the ontology does not declare a relationship it needs', () => {
  const document = parse(readFileSync(ONTOLOGY_PATH, 'utf8'));
  document.classes.UnmatchedName.slots = document.classes.UnmatchedName.slots.filter(
    (slot) => slot !== 'CANDIDATE',
  );
  delete document.slots.CANDIDATE;
  const directory = tempDir('farmbot-graph-ontology-');
  const ontologyPath = join(directory, 'farmbot.linkml.yaml');
  writeFileSync(ontologyPath, stringify(document));
  const out = join(directory, 'out');

  const result = runGraph([
    '--extract',
    EXTRACT_PATH,
    '--ontology',
    ontologyPath,
    '--recipe',
    'full',
    '--out',
    out,
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /undeclared relationship type CANDIDATE/);
  assert.equal(existsSync(join(out, 'farmbot.seed.json')), false);
});

test('the part recipe is a strict, reachable subset of the full graph', () => {
  const out = tempDir('farmbot-graph-part-');
  const result = runGraph([
    '--extract',
    EXTRACT_PATH,
    '--recipe',
    'part',
    '--out',
    out,
  ]);
  assert.equal(result.status, 0, result.stderr);

  const partSeed = JSON.parse(
    readFileSync(join(out, 'farmbot.part.seed.json'), 'utf8'),
  );
  validateSeed(partSeed, ontology);

  const parts = partSeed.nodes.filter((node) => node.labels.includes('Part'));
  assert.equal(parts.length, 1);
  assert.equal(parts[0].properties.name, 'Belt');

  const fullIds = nodeIds(fullSeed);
  const fullEdgeKeys = edgeKeys(fullSeed);
  for (const node of partSeed.nodes) {
    assert.ok(fullIds.has(node.id), `node ${node.id} is not in the full graph`);
  }
  for (const edge of partSeed.edges) {
    const key = `${edge.type}\u0000${edge.from}\u0000${edge.to}`;
    assert.ok(fullEdgeKeys.has(key), `edge ${key} is not in the full graph`);
  }
  assert.ok(partSeed.nodes.length < fullSeed.nodes.length);
  assert.ok(partSeed.edges.length < fullSeed.edges.length);

  const reachable = scopeGraphToPart(fullSeed, 'Belt');
  assert.deepEqual(
    partSeed.nodes.map((node) => node.id),
    reachable.nodes.map((node) => node.id),
  );
  assert.deepEqual(partSeed.edges, reachable.edges);
});
