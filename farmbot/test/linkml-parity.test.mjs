import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';
import { loadOntographia } from '@edgesentry/ontographia-wasm';
import { loadOntology } from '../scripts/graph.mjs';
import { parseRelationshipEndpoints } from '../../src/farmbot/ontology-relationships.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');

const WASM_PATH = resolve(
  ROOT,
  'node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm',
);
const FARMBOT_LINKML_PATH = resolve(ROOT, 'farmbot/ontology/farmbot.linkml.yaml');
const PLM_LINKML_PATH = resolve(ROOT, 'vendor/ontographia/data/plm.linkml.yaml');

const og = await loadOntographia(readFileSync(WASM_PATH));

async function loadTsModule(relativePath) {
  const source = readFileSync(join(ROOT, relativePath), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: relativePath,
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`);
}

const EXPECTED_FARMBOT_CLASSES = [
  'AssemblyChapter',
  'Bag',
  'BomCategory',
  'Carton',
  'Correspondence',
  'DesignChange',
  'Item',
  'Kit',
  'ManufacturingContainer',
  'Material',
  'Part',
  'PartVariant',
  'PreAssembly',
  'ProductVariant',
  'QuantityComparison',
  'QuantityDifference',
  'ServiceProcedure',
  'Structure',
  'UnmatchedName',
  'Usage',
];

const EXPECTED_FARMBOT_RELATIONSHIPS = {
  AFFECTS_PART: { from: 'DesignChange', to: 'Part' },
  APPLIES_TO: { from: 'Usage', to: 'ProductVariant' },
  CANDIDATE: { from: 'UnmatchedName', to: 'Part' },
  COMPARED_IN: { from: 'QuantityComparison', to: 'ManufacturingContainer' },
  COMPARES_PART: { from: 'QuantityComparison', to: 'Part' },
  FOR_VARIANT: { from: 'QuantityComparison', to: 'ProductVariant' },
  HAS_MATERIAL: { from: 'Part', to: 'Material' },
  HAS_PART_VARIANT: { from: 'Part', to: 'PartVariant' },
  HAS_USAGE: { from: 'Structure', to: 'Usage' },
  IN_CATEGORY: { from: 'Part', to: 'BomCategory' },
  SEEN_IN: { from: 'UnmatchedName', to: 'Structure' },
  USES_ITEM: { from: 'Usage', to: 'Item' },
};

const EXPECTED_PLM_COMPILED = {
  '01_affected_products.json': {
    query:
      'CYPHER 25\nMATCH (bracket:Part)<-[:CONTAINS]-(assembly:Assembly)\nFILTER bracket.part_number = $param_0\nRETURN assembly.part_number AS part_number, assembly.name AS name\nLIMIT 20',
    params: { param_0: 'DEMO-BRKT-01' },
  },
  '02_affected_bop.json': {
    query:
      'CYPHER 25\nMATCH (operation:Operation)-[:PERFORMED_AT]->(work_center:WorkCenter)\nFILTER operation.name = $param_0\nRETURN operation.name AS operation_name, work_center.name AS work_center_name\nLIMIT 20',
    params: { param_0: 'OP-BRKT-MOUNT' },
  },
  '03_affected_customers.json': {
    query:
      'CYPHER 25\nMATCH (bracket:Part)<-[:CONTAINS]-(assembly:Assembly)-[:ORDERED_BY]->(customer:Customer)\nFILTER bracket.part_number = $param_0\nRETURN assembly.part_number AS part_number, customer.name AS customer_name\nLIMIT 20',
    params: { param_0: 'DEMO-BRKT-01' },
  },
  '04_alternatives.json': {
    query:
      'CYPHER 25\nMATCH (bracket:Part)-[:ALTERNATE_OF]->(alternate:Part)\nFILTER bracket.part_number = $param_0\nRETURN alternate.part_number AS alternate_part_number, alternate.name AS alternate_name\nLIMIT 20',
    params: { param_0: 'DEMO-BRKT-01' },
  },
  '05_residual_risk.json': {
    query:
      'CYPHER 25\nMATCH (eco:ECO)-[:AFFECTS]->(item:Item)\nFILTER eco.eco_id = $param_0 AND eco.status = $param_1\nRETURN eco.eco_id AS eco_id, eco.status AS eco_status, item AS affected_item\nLIMIT 20',
    params: { param_0: 'DEMO-ECO-FAN-01', param_1: 'open' },
  },
};

test('FarmBot LinkML schema preserves exact class hierarchy, labels, and relationship endpoints', () => {
  const fbText = readFileSync(FARMBOT_LINKML_PATH, 'utf8');
  const parsed = loadOntology(FARMBOT_LINKML_PATH);

  assert.deepEqual([...parsed.classNames].sort(), EXPECTED_FARMBOT_CLASSES);
  assert.deepEqual(
    Object.fromEntries([...parsed.relationships.entries()].sort()),
    EXPECTED_FARMBOT_RELATIONSHIPS,
  );
  assert.deepEqual(
    Object.fromEntries([...parseRelationshipEndpoints(fbText).entries()].sort()),
    EXPECTED_FARMBOT_RELATIONSHIPS,
  );
  assert.deepEqual(parsed.labelsFor('Kit'), ['Kit', 'ManufacturingContainer', 'Item', 'Structure']);
  assert.deepEqual(parsed.labelsFor('QuantityDifference'), [
    'QuantityDifference',
    'QuantityComparison',
    'Correspondence',
  ]);
});

test('FarmBot and /ods/ Demo 2 intents compile identically through Ontographia LinkMlAdapter', () => {
  const fbText = readFileSync(FARMBOT_LINKML_PATH, 'utf8');
  const gold = JSON.parse(readFileSync(resolve(ROOT, 'farmbot/checks/compiled.gold.json'), 'utf8'));
  const checkFiles = readdirSync(resolve(ROOT, 'farmbot/checks'))
    .filter((f) => f.endsWith('.json') && f !== 'compiled.gold.json')
    .sort();

  const goldByFile = new Map(
    gold.intents.map((entry) => [entry.file, { query: entry.query, params: entry.params }]),
  );
  assert.equal(checkFiles.length, goldByFile.size);
  for (const file of checkFiles) {
    const intent = JSON.parse(readFileSync(resolve(ROOT, 'farmbot/checks', file), 'utf8'));
    const expected = goldByFile.get(file);
    assert.ok(expected, `missing gold entry for ${file}`);
    const withHint = og.buildCypher(fbText, intent, {
      dialect: 'cypher25',
      ontologyPathHint: 'farmbot.linkml.yaml',
    });
    const withoutHint = og.buildCypher(fbText, intent, { dialect: 'cypher25' });
    assert.deepEqual(withHint, expected, `FarmBot check parity mismatch on ${file}`);
    assert.deepEqual(withoutHint, expected, `Content-detected LinkML mismatch on ${file}`);
  }

  const odsPartsIntent = JSON.parse(
    readFileSync(resolve(ROOT, 'ods/demo2/intents/stage2-parts.json'), 'utf8'),
  );
  const odsCompiled = og.buildCypher(fbText, odsPartsIntent, {
    dialect: 'cypher25',
    ontologyPathHint: 'farmbot.linkml.yaml',
  });
  assert.deepEqual(odsCompiled, {
    query: 'CYPHER 25\nMATCH (part:Part)\nRETURN part AS part\nLIMIT 1000',
    params: {},
  });

  // Validation parity: unknown class and unknown property must still reject.
  assert.throws(
    () =>
      og.buildCypher(
        fbText,
        {
          start: { class: 'Part', alias: 'p' },
          filter: [{ alias: 'p', property: 'not_a_real_slot', op: 'eq', value: 'x' }],
          return: [{ alias: 'p', property: 'name', as_name: 'name' }],
          limit: 1,
        },
        { dialect: 'cypher25', ontologyPathHint: 'farmbot.linkml.yaml' },
      ),
    /unknown property/i,
  );
  assert.throws(
    () =>
      og.buildCypher(
        fbText,
        {
          start: { class: 'NonExistentClass', alias: 'n' },
          return: [{ alias: 'n', as_name: 'n' }],
          limit: 1,
        },
        { dialect: 'cypher25', ontologyPathHint: 'farmbot.linkml.yaml' },
      ),
    /unknown class/i,
  );
});

test('PLM LinkML schema compiles and executes all 5 intents identically through LinkMlAdapter', async () => {
  const plmText = readFileSync(PLM_LINKML_PATH, 'utf8');
  const plmDir = resolve(ROOT, 'vendor/ontographia/data');
  const fixture = JSON.parse(
    readFileSync(join(plmDir, 'fixtures/deskfan_eol.graph.json'), 'utf8'),
  );
  const executor = await loadTsModule('src/lib/executor.ts');
  const hierarchy = executor.parseOntology(plmText);

  for (const sub of ['Part', 'Assembly', 'Revision', 'Substance']) {
    assert.ok(hierarchy.ancestorsOf(sub).has('Item'), `${sub} must inherit from Item`);
  }

  for (const [file, expected] of Object.entries(EXPECTED_PLM_COMPILED)) {
    const intent = JSON.parse(readFileSync(join(plmDir, 'intents', file), 'utf8'));
    const withHint = og.buildCypher(plmText, intent, {
      dialect: 'cypher25',
      ontologyPathHint: 'plm.linkml.yaml',
    });
    const withoutHint = og.buildCypher(plmText, intent, { dialect: 'cypher25' });
    assert.deepEqual(withHint, expected, `PLM compiled parity mismatch on ${file}`);
    assert.deepEqual(withoutHint, expected, `PLM content-detected LinkML mismatch on ${file}`);

    const execResult = executor.executeIntent(fixture, intent, plmText);
    assert.ok(execResult.rows.length > 0, `PLM execution returned 0 rows for ${file}`);
  }

  // Validation parity: unknown property must reject.
  assert.throws(
    () =>
      og.buildCypher(
        plmText,
        {
          start: { class: 'Part', alias: 'p' },
          filter: [{ alias: 'p', property: 'not_a_real_slot', op: 'eq', value: 'x' }],
          return: [{ alias: 'p', property: 'part_number', as_name: 'part_number' }],
          limit: 1,
        },
        { dialect: 'cypher25', ontologyPathHint: 'plm.linkml.yaml' },
      ),
    /unknown property/i,
  );
});
