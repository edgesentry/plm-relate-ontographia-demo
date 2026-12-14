import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { DuckDBInstance } from '@duckdb/node-api';
import { parse } from 'yaml';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const ONTOLOGY_PATH = resolve(ROOT, 'farmbot/ontology/farmbot.linkml.yaml');
const DOC_PATH = resolve(ROOT, 'farmbot/docs/ontology.md');
const EXTRACT = resolve(ROOT, 'farmbot/scripts/extract.mjs');
const WASM_PATH = resolve(
  ROOT,
  'node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm',
);

const NAMESPACE = 'http://example.org/farmbot-demo#';
const LINKML_PREFIX = 'https://w3id.org/linkml/';
const TOP_LEVEL_KEYS = [
  'classes',
  'default_range',
  'description',
  'id',
  'linkml_version',
  'name',
  'prefixes',
  'slots',
];
const CLASS_KEYS = ['description', 'is_a', 'mixins', 'slot_usage', 'slots'];
const SLOT_KEYS = ['identifier', 'multivalued', 'range', 'required', 'slot_uri'];
const DATATYPES = new Set(['string', 'integer', 'float', 'boolean', 'date', 'datetime', 'uri', 'curie', 'ncname']);
const REQUIRED_CLASSES = [
  'Part',
  'AssemblyChapter',
  'PreAssembly',
  'Kit',
  'Bag',
  'Carton',
  'ProductVariant',
  'Usage',
  'QuantityComparison',
  'QuantityDifference',
  'UnmatchedName',
  'ServiceProcedure',
  'DesignChange',
];

// Class -> the extract tables its properties are allowed to come from.
const SOURCE_TABLES = {
  Part: ['part'],
  PartVariant: ['part_variant'],
  BomCategory: ['bom_category'],
  Structure: ['assembly_page', 'preassembly_page', 'packing_page', 'service_page'],
  AssemblyChapter: ['assembly_page'],
  PreAssembly: ['preassembly_page'],
  ServiceProcedure: ['service_page'],
  Kit: ['packing_page'],
  Carton: ['packing_page'],
  Bag: ['packing_item', 'preassembly_reference'],
  Usage: [
    'assembly_reference',
    'preassembly_reference',
    'packing_item',
    'service_reference',
  ],
  QuantityComparison: ['quantity_comparison'],
  QuantityDifference: ['quantity_difference'],
  UnmatchedName: ['unmatched_name'],
  DesignChange: ['change_note'],
};

// Ontology-level names the FarmBot ontology document describes as derived
// rather than read from one column.
const DERIVED_PROPERTIES = new Set([
  'ProductVariant.code',
  'ProductVariant.label',
  'Usage.quantity',
  'Usage.unit',
  'DesignChange.path',
  'DesignChange.line',
]);

// Strings that would mean the FarmBot ontology or its document leaked into
// the unrelated product-structure demo.
const FORBIDDEN_STRINGS = ['plm.linkml', 'vendor/', 'deskfan', 'desk-fan', 'src/'];

const ontologyText = readFileSync(ONTOLOGY_PATH, 'utf8');
const ontology = parse(ontologyText);

function classNames() {
  return new Set(Object.keys(ontology.classes ?? {}));
}

function keysOf(value) {
  return Object.keys(value).sort();
}

test('the ontology declares a unique, fully referenced LinkML class and slot graph', () => {
  assert.deepEqual(keysOf(ontology), TOP_LEVEL_KEYS);
  assert.equal(ontology.name, 'farmbot');
  assert.equal(typeof ontology.linkml_version, 'string');
  assert.equal(ontology.default_range, 'string');
  assert.deepEqual(Object.keys(ontology.prefixes).sort(), ['fb', 'linkml']);
  assert.equal(ontology.prefixes.fb, NAMESPACE);
  assert.equal(ontology.prefixes.linkml, LINKML_PREFIX);

  const classes = classNames();
  for (const [name, entry] of Object.entries(ontology.classes)) {
    assert.equal(typeof name, 'string');
    assert.ok(name.length > 0, 'class name must not be empty');
    assert.deepEqual(keysOf(entry).filter((key) => !CLASS_KEYS.includes(key)), []);
    if (entry.description !== undefined) {
      assert.equal(typeof entry.description, 'string');
      assert.ok(entry.description.trim().length > 0, `empty description on ${name}`);
    }
    if (entry.is_a !== undefined) {
      assert.ok(classes.has(entry.is_a), `${name} extends undeclared class ${entry.is_a}`);
    }
    for (const mixin of entry.mixins ?? []) {
      assert.ok(classes.has(mixin), `${name} mixes in undeclared class ${mixin}`);
    }
  }

  for (const [slotName, slot] of Object.entries(ontology.slots)) {
    assert.deepEqual(
      keysOf(slot).filter((key) => !SLOT_KEYS.includes(key)),
      [],
      `${slotName} has an unknown slot key`,
    );
    assert.equal(typeof slot.range, 'string', `${slotName} must declare a range`);
    assert.ok(
      classes.has(slot.range) || DATATYPES.has(slot.range),
      `${slotName} has unknown range ${slot.range}`,
    );
    for (const flag of ['required', 'identifier', 'multivalued']) {
      if (slot[flag] !== undefined) assert.equal(typeof slot[flag], 'boolean');
    }
  }

  const relationships = new Set();
  const propertyPairs = new Set();
  for (const [className, entry] of Object.entries(ontology.classes)) {
    for (const slotName of entry.slots ?? []) {
      const slot = ontology.slots[slotName];
      assert.ok(slot, `${className} references undeclared slot ${slotName}`);
      if (classes.has(slot.range)) {
        assert.ok(!relationships.has(slotName), `duplicate relationship ${slotName}`);
        relationships.add(slotName);
      } else {
        const pair = `${className}.${slotName}`;
        assert.ok(!propertyPairs.has(pair), `duplicate property ${pair}`);
        propertyPairs.add(pair);
      }
    }
  }
  assert.equal(relationships.size, 12, 'expected 12 FarmBot relationships');

  for (const name of REQUIRED_CLASSES) {
    assert.ok(classes.has(name), `missing required class ${name}`);
  }

  assert.equal(ontology.classes.QuantityDifference.is_a, 'QuantityComparison');
  assert.equal(ontology.classes.ManufacturingContainer.is_a, 'Structure');
  assert.deepEqual(ontology.classes.ManufacturingContainer.mixins, ['Item']);
});

test('the ontology and its document stay independent of the other demo', () => {
  const doc = readFileSync(DOC_PATH, 'utf8');
  for (const forbidden of FORBIDDEN_STRINGS) {
    for (const [label, text] of [
      ['ontology', ontologyText],
      ['document', doc],
    ]) {
      assert.ok(
        !text.includes(forbidden),
        `${label} must not contain ${forbidden}`,
      );
    }
  }
});

async function readRowsFrom(dbPath, sql) {
  const instance = await DuckDBInstance.create(dbPath, { access_mode: 'READ_ONLY' });
  try {
    const connection = await instance.connect();
    try {
      return await (await connection.runAndReadAll(sql)).getRowObjectsJS();
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

async function queryRows(sql) {
  // Build the extract into a private temp directory and read only that
  // copy. The committed farmbot/dist tree is a read-only source of
  // expected bytes; this file must not open farmbot/dist/farmbot.duckdb.
  const directory = mkdtempSync(join(tmpdir(), 'farmbot-ontology-'));
  try {
    const built = spawnSync(process.execPath, [EXTRACT, '--out', directory], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.equal(built.status, 0, `extract failed:\n${built.stderr}\n${built.stdout}`);
    return await readRowsFrom(join(directory, 'farmbot.duckdb'), sql);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('every modelled property is a real extract column', async () => {
  const rows = await queryRows(
    'SELECT table_name, column_name FROM information_schema.columns ORDER BY table_name, column_name',
  );
  const columnsByTable = new Map();
  for (const row of rows) {
    if (!columnsByTable.has(row.table_name)) columnsByTable.set(row.table_name, new Set());
    columnsByTable.get(row.table_name).add(row.column_name);
  }

  const classes = classNames();
  for (const [ownerClass, entry] of Object.entries(ontology.classes)) {
    for (const slotName of entry.slots ?? []) {
      const slot = ontology.slots[slotName];
      if (!slot || classes.has(slot.range)) continue;
      const pair = `${ownerClass}.${slotName}`;
      if (DERIVED_PROPERTIES.has(pair)) continue;
      const tables = SOURCE_TABLES[ownerClass];
      assert.ok(
        tables,
        `${pair} is owned by ${ownerClass}, which has no declared source table`,
      );
      const found = tables.filter((table) => {
        const columns = columnsByTable.get(table);
        assert.ok(columns, `source table ${table} is missing from the extract`);
        return columns.has(slotName);
      });
      assert.ok(
        found.length > 0,
        `${pair} is not a column of any of ${tables.join(', ')}`,
      );
    }
  }

  for (const pair of DERIVED_PROPERTIES) {
    const [owner] = pair.split('.');
    assert.ok(classes.has(owner), `derived property ${pair} names an undeclared class`);
  }
});

const intents = {
  kitUsage: {
    start: { class: 'Kit', alias: 'k' },
    traverse: [
      { relationship: 'HAS_USAGE', direction: 'out', to: { class: 'Usage', alias: 'u' } },
      { relationship: 'USES_ITEM', direction: 'out', to: { class: 'Part', alias: 'p' } },
    ],
    filter: [{ alias: 'p', property: 'name', op: 'eq', value: 'M5 x 10mm Screw' }],
    return: [
      { alias: 'k', property: 'path', as_name: 'kit' },
      { alias: 'u', property: 'quantity', as_name: 'quantity' },
    ],
    limit: 20,
  },
  partCategory: {
    start: { class: 'Part', alias: 'p' },
    traverse: [
      { relationship: 'IN_CATEGORY', direction: 'out', to: { class: 'BomCategory', alias: 'c' } },
    ],
    filter: [{ alias: 'c', property: 'slug', op: 'eq', value: 'fasteners-and-hardware' }],
    return: [
      { alias: 'p', property: 'name', as_name: 'part' },
      { alias: 'c', property: 'title', as_name: 'category' },
    ],
    limit: 50,
  },
  quantityDifference: {
    start: { class: 'QuantityDifference', alias: 'd' },
    traverse: [
      { relationship: 'COMPARES_PART', direction: 'out', to: { class: 'Part', alias: 'p' } },
    ],
    return: [
      { alias: 'p', property: 'name', as_name: 'part' },
      { alias: 'd', property: 'packing_minus_part', as_name: 'difference' },
    ],
    limit: 20,
  },
};

const enginePromise = (await import('@edgesentry/ontographia-wasm')).loadOntographia(
  readFileSync(WASM_PATH),
);

function build(intent) {
  return enginePromise.then((og) =>
    og.buildCypher(ontologyText, intent, { ontologyPathHint: 'farmbot.linkml.yaml' }),
  );
}

test('a kit-to-part intent compiles to parameter-bound Cypher', async () => {
  const { query, params } = await build(intents.kitUsage);
  assert.ok(
    query.includes('MATCH (k:Kit)-[:HAS_USAGE]->(u:Usage)-[:USES_ITEM]->(p:Part)'),
    query,
  );
  assert.match(query, /k\.path AS kit/);
  assert.match(query, /u\.quantity AS quantity/);
  assert.match(query, /LIMIT 20/);

  const bound = Object.entries(params).filter(([, value]) => value === 'M5 x 10mm Screw');
  assert.equal(bound.length, 1, JSON.stringify(params));
  assert.ok(query.includes(`$${bound[0][0]}`), query);
});

test('a part-to-category intent can filter and return category properties', async () => {
  const { query, params } = await build(intents.partCategory);
  assert.ok(query.includes('MATCH (p:Part)-[:IN_CATEGORY]->(c:BomCategory)'), query);
  assert.match(query, /c\.title AS category/);
  const bound = Object.entries(params).filter(([, value]) => value === 'fasteners-and-hardware');
  assert.equal(bound.length, 1, JSON.stringify(params));
  assert.ok(query.includes(`$${bound[0][0]}`), query);
});

test('a quantity-difference intent compiles to Cypher', async () => {
  const { query } = await build(intents.quantityDifference);
  assert.ok(
    query.includes('MATCH (d:QuantityDifference)-[:COMPARES_PART]->(p:Part)'),
    query,
  );
  assert.match(query, /p\.name AS part/);
  assert.match(query, /d\.packing_minus_part AS difference/);
});

test('a filter on an unknown property is rejected', async () => {
  const intent = {
    start: { class: 'Part', alias: 'p' },
    filter: [{ alias: 'p', property: 'not_a_column', op: 'eq', value: 'x' }],
    return: [{ alias: 'p', property: 'name', as_name: 'name' }],
    limit: 1,
  };
  await assert.rejects(build(intent), /unknown property/i);
});
