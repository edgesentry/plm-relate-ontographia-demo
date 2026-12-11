// Minimal Turtle parsing for the ODS fixture files.
//
// This is NOT a Turtle implementation. It reads exactly the shapes the pinned
// ODS `*_Instance.ttl`, `*_API.ttl` and `*_AspectModel.ttl` files use:
//
//   - `@prefix name: <iri> .` directives (no `@base`, no blank-node labels);
//   - statements whose terminator `.` sits at the end of a line (statements
//     may wrap across continuation lines joined by `;` and `,`);
//   - full-line `#` comments (never stripped inside tokens or IRIs);
//   - objects that are prefixed names, `<iri>` terms, plain literals with an
//     optional `^^datatype`, collections `( ... )` and blank-node property
//     lists `[ ... ]`, which are kept as opaque tokens.
//
// Anything beyond that (multi-line string literals, escapes, anonymized nodes)
// is out of scope for these fixtures and is simply not understood.

/** rdf:type, spelled the Turtle way. */
export const TYPE_KEYWORD = 'a';
const TYPE_IRI = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

/**
 * Parse the `@prefix` directives of a Turtle document.
 *
 * @param {string} text
 * @returns {Map<string, string>} prefix name (may be empty for `:`) to IRI.
 */
export function parsePrefixes(text) {
  const prefixes = new Map();
  for (const match of text.matchAll(/@prefix\s+([A-Za-z][A-Za-z0-9_.-]*)?\s*:\s*<([^>]*)>\s*\.?/g)) {
    prefixes.set(match[1] ?? '', match[2]);
  }
  return prefixes;
}

/**
 * Split a document into statement strings, dropping comments and directives.
 *
 * @param {string} text
 * @returns {string[]} One entry per `.`-terminated statement, joined on one
 *   line. An unterminated tail is returned as its own entry.
 */
export function splitStatements(text) {
  const statements = [];
  let current = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('@')) {
      // Prefix/base directives are consumed by `parsePrefixes`.
      continue;
    }
    current.push(line);
    if (line.endsWith('.')) {
      statements.push(current.join(' '));
      current = [];
    }
  }
  if (current.length > 0) statements.push(current.join(' '));
  return statements;
}

/**
 * Tokenize one statement: IRIs and literals stay whole, punctuation is its
 * own token, bracketed groups collapse to a single opaque token.
 *
 * @param {string} statement
 * @returns {string[]}
 */
export function tokenizeStatement(statement) {
  const tokens = [];
  let index = 0;
  while (index < statement.length) {
    const character = statement[index];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (character === '<') {
      const end = statement.indexOf('>', index);
      tokens.push(statement.slice(index, end + 1));
      index = end + 1;
      continue;
    }
    if (character === '"') {
      let end = index + 1;
      while (end < statement.length) {
        if (statement[end] === '\\') end += 2;
        else if (statement[end] === '"') break;
        else end += 1;
      }
      let token = statement.slice(index, end + 1);
      index = end + 1;
      const suffix = statement.slice(index).match(/^(\^\^[^\s;,)\]]+|@[A-Za-z-]+)/);
      if (suffix) {
        token += suffix[1];
        index += suffix[1].length;
      }
      tokens.push(token);
      continue;
    }
    if (character === '(' || character === ')') {
      tokens.push(character);
      index += 1;
      continue;
    }
    if (character === '[' || character === ']') {
      const depth = character === '[' ? 1 : -1;
      if (depth > 0) {
        let scan = index + 1;
        let level = 1;
        while (scan < statement.length && level > 0) {
          if (statement[scan] === '[') level += 1;
          else if (statement[scan] === ']') level -= 1;
          scan += 1;
        }
        tokens.push(statement.slice(index, scan));
        index = scan;
      } else {
        tokens.push(character);
        index += 1;
      }
      continue;
    }
    if (character === ';' || character === ',' || character === '.') {
      tokens.push(character);
      index += 1;
      continue;
    }
    let end = index;
    while (end < statement.length && !/[\s;,.)\]]/.test(statement[end])) {
      end += 1;
    }
    tokens.push(statement.slice(index, end));
    index = end;
  }
  return tokens;
}

/**
 * Parse one statement into a subject and its predicate/object groups.
 *
 * @param {string[]} tokens Output of `tokenizeStatement`.
 * @returns {{
 *   subject: string,
 *   types: string[],
 *   objectsByPredicate: Map<string, string[]>,
 * }} Object tokens as written (not expanded); `a` becomes the rdf:type IRI.
 *   A later group for the same predicate extends the earlier object list.
 */
export function parseStatement(tokens) {
  if (tokens.length === 0) {
    return { subject: '', types: [], objectsByPredicate: new Map() };
  }
  const subject = tokens[0];
  const objectsByPredicate = new Map();
  let predicate = null;
  let expecting = 'predicate';
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '.') break;
    if (token === ';') {
      expecting = 'predicate';
      continue;
    }
    if (token === ',') {
      if (predicate !== null) expecting = 'object';
      continue;
    }
    if (expecting === 'predicate') {
      predicate = token === TYPE_KEYWORD ? TYPE_IRI : token;
      if (!objectsByPredicate.has(predicate)) objectsByPredicate.set(predicate, []);
      expecting = 'object';
      continue;
    }
    objectsByPredicate.get(predicate).push(token);
  }
  const types = objectsByPredicate.get(TYPE_IRI) ?? [];
  return { subject, types, objectsByPredicate };
}

/**
 * Expand a term against a prefix map: `<iri>` verbatim, `prefix:local` through
 * the map (the empty prefix covers `:local`), `a` as rdf:type.
 *
 * @param {string} token
 * @param {Map<string, string>} prefixes
 * @returns {string | null} The expanded IRI, or null when the token is a
 *   literal, an opaque bracketed group, or an unknown prefix.
 */
export function expandTerm(token, prefixes) {
  if (token === TYPE_KEYWORD) return TYPE_IRI;
  if (token.startsWith('<') && token.endsWith('>')) return token.slice(1, -1);
  if (token.startsWith('"') || token.startsWith('[') || token.startsWith('(')) return null;
  const separator = token.indexOf(':');
  if (separator === -1) return null;
  const prefix = token.slice(0, separator);
  if (!prefixes.has(prefix)) return null;
  return prefixes.get(prefix) + token.slice(separator + 1);
}

/**
 * The local part of a written term: `prefix:Local` -> `Local`, `:Local` ->
 * `Local`, `<...#Local>` -> `Local` (after the last `#` or `/`).
 *
 * @param {string} token
 * @returns {string}
 */
export function localName(token) {
  if (token.startsWith('<') && token.endsWith('>')) {
    const iri = token.slice(1, -1);
    const boundary = Math.max(iri.lastIndexOf('#'), iri.lastIndexOf('/'));
    return boundary === -1 ? iri : iri.slice(boundary + 1);
  }
  const separator = token.indexOf(':');
  return separator === -1 ? token : token.slice(separator + 1);
}

/**
 * Parse a whole document into statements with expanded subjects and types.
 *
 * @param {string} text
 * @returns {Array<{
 *   subject: string,
 *   subjectIri: string | null,
 *   types: string[],
 *   objectsByPredicate: Map<string, string[]>,
 * }>}
 */
export function parseDocument(text) {
  const prefixes = parsePrefixes(text);
  return splitStatements(text)
    .map((statement) => parseStatement(tokenizeStatement(statement)))
    .filter((parsed) => parsed.subject !== '')
    .map((parsed) => ({
      ...parsed,
      subjectIri: expandTerm(parsed.subject, prefixes),
    }));
}
