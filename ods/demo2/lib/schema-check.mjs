// A small JSON Schema checker for the keywords the Demo 2 schemas use.
//
// It covers the demo exchange schema (ods/demo2/schema/) and the upstream
// Lean PLM definitions fetched at run time (lib/upstream.mjs). Any keyword it
// does not implement throws, so a schema change can never be skipped silently.

const ANNOTATIONS = new Set([
  '$schema', '$id', '$comment', '$defs', 'title', 'description', 'examples', 'default',
]);
const SUPPORTED = new Set([
  '$ref', 'allOf', 'type', 'enum', 'const', 'properties', 'required',
  'additionalProperties', 'items', 'minItems', 'minLength', 'pattern', 'format', 'minimum',
]);
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** @param {unknown} value */
function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** @param {string} expected @param {string} actual */
function typeMatches(expected, actual) {
  return expected === actual || (expected === 'number' && actual === 'integer');
}

/** @param {object} root @param {string} ref */
function resolveRef(root, ref) {
  const match = /^#\/\$defs\/([A-Za-z0-9_-]+)$/.exec(ref);
  if (!match || !root.$defs || !(match[1] in root.$defs)) {
    throw new Error(`unresolvable $ref ${ref}`);
  }
  return root.$defs[match[1]];
}

/** @param {string} format @param {string} value */
function formatMatches(format, value) {
  if (format === 'uri') {
    if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return false;
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  }
  if (format === 'date-time') return DATE_TIME.test(value);
  throw new Error(`unsupported format ${format}`);
}

function check(schema, value, root, path, errors) {
  if (schema === true) return;
  if (schema === false) {
    errors.push(`${path}: no value is allowed here`);
    return;
  }
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED.has(key) && !ANNOTATIONS.has(key)) {
      throw new Error(`unsupported JSON Schema keyword ${key} at ${path}`);
    }
  }
  if (schema.$ref !== undefined) check(resolveRef(root, schema.$ref), value, root, path, errors);
  for (const part of schema.allOf ?? []) check(part, value, root, path, errors);
  const actual = typeOf(value);
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(type, actual))) {
      errors.push(`${path}: expected ${types.join(' or ')}, got ${actual}`);
      return;
    }
  }
  if (schema.enum !== undefined
    && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    errors.push(`${path}: expected ${JSON.stringify(schema.const)}`);
  }
  if (actual === 'object') {
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) errors.push(`${path}: missing required property ${name}`);
    }
    const properties = schema.properties ?? {};
    for (const [name, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, name)) {
        check(properties[name], item, root, `${path}.${name}`, errors);
      } else if (schema.additionalProperties !== undefined) {
        check(schema.additionalProperties, item, root, `${path}.${name}`, errors);
      }
    }
  }
  if (actual === 'array') {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: expected at least ${schema.minItems} items`);
    }
    if (schema.items !== undefined) {
      value.forEach((item, index) => check(schema.items, item, root, `${path}[${index}]`, errors));
    }
  }
  if (actual === 'string') {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) {
      errors.push(`${path}: shorter than ${schema.minLength}`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
      errors.push(`${path}: does not match ${schema.pattern}`);
    }
    if (schema.format !== undefined && !formatMatches(schema.format, value)) {
      errors.push(`${path}: not a valid ${schema.format}`);
    }
  }
  if ((actual === 'number' || actual === 'integer') && schema.minimum !== undefined
    && value < schema.minimum) {
    errors.push(`${path}: below minimum ${schema.minimum}`);
  }
}

/** Reject unsupported keywords anywhere in a schema, visited or not. */
function assertSupported(schema, path) {
  if (typeof schema === 'boolean') return;
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error('schema at ' + path + ' is not an object or boolean');
  }
  for (const [key, item] of Object.entries(schema)) {
    if (!SUPPORTED.has(key) && !ANNOTATIONS.has(key)) {
      throw new Error('unsupported JSON Schema keyword ' + key + ' at ' + path);
    }
    if (key === 'properties' || key === '$defs') {
      for (const [name, sub] of Object.entries(item)) assertSupported(sub, path + '.' + key + '.' + name);
    } else if (key === 'allOf') {
      item.forEach((sub, index) => assertSupported(sub, path + '.allOf[' + index + ']'));
    } else if (key === 'items' || key === 'additionalProperties') {
      assertSupported(item, path + '.' + key);
    } else if (key === 'format' && item !== 'uri' && item !== 'date-time') {
      throw new Error('unsupported format ' + item + ' at ' + path);
    } else if (key === 'pattern') {
      new RegExp(item, 'u');
    }
  }
}

/**
 * Check a value against a schema.
 *
 * @param {object | boolean} schema
 * @param {unknown} value
 * @param {{ root?: object, path?: string, checkAll?: boolean }} [options] `root`
 *   holds the `$defs` that `$ref` points into; defaults to `schema`. By
 *   default every keyword in `root` is checked, visited or not; `checkAll:
 *   false` checks only the schemas the value reaches.
 * @returns {string[]} One message per violation; empty when the value passes.
 */
export function schemaErrors(schema, value, options = {}) {
  const errors = [];
  const root = options.root ?? schema;
  if (options.checkAll !== false) {
    assertSupported(root, '#');
    if (root !== schema) assertSupported(schema, '$');
  }
  check(schema, value, root, options.path ?? '$', errors);
  return errors;
}
