#!/usr/bin/env node
// ODS Demo 3, Stage 1: discover, verify, and query a priora public snapshot.
//
//   node ods/demo3/scripts/ods-demo3.mjs [--query <term> | --snapshot <id>]
//     [--intent <path>] [--catalog <path>] [--json]
//
// Exit codes:
//   0  verified snapshot and returned priora query JSON
//   2  catalog search returned no match or an ambiguous match
//   1  operational error (bad arguments, manifest/digest mismatch, priora error)

import { canonicalJson } from '../../../src/farmbot/agent/canonical.mjs';
import { NotFoundError, runDemo3 } from '../lib/run.mjs';

const USAGE = `Usage: npm run ods:priora-query -- [--query <term> | --snapshot <id>] [--intent <path>] [--catalog <path>] [--json]

  --query <term>     Search the snapshot catalog (e.g. SO-101)
  --snapshot <id>    Select an exact snapshot id from the catalog (e.g. so101-public)
  --intent <path>    Override the preset priora Intent JSON file
  --catalog <path>   Use another snapshot catalog JSON file
  --json             Print the full result object as JSON`;

function parseArgs(argv) {
  const options = {
    query: undefined,
    snapshotId: undefined,
    intentPath: undefined,
    catalogPath: undefined,
    json: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--query' || arg === '--snapshot' || arg === '--intent' || arg === '--catalog') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${arg} needs a value`);
      }
      if (arg === '--query') options.query = value;
      else if (arg === '--snapshot') options.snapshotId = value;
      else if (arg === '--intent') options.intentPath = value;
      else options.catalogPath = value;
      index += 1;
    } else if (arg === '--json') {
      options.json = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!options.query && !options.snapshotId) {
    throw new Error('--query or --snapshot is required');
  }
  if (options.query && options.snapshotId) {
    throw new Error('use either --query or --snapshot, not both');
  }
  return options;
}

function printReport(result) {
  const entry = result.catalogEntry;
  const ver = result.verification;
  console.log(`snapshot:    ${entry.id} (${entry.title})`);
  console.log(`publisher:   ${entry.publisher?.name ?? entry.publisher}`);
  console.log(`license:     ${entry.license}`);
  console.log(`retrievedAt: ${entry.retrievedAt}`);
  console.log(`manifest:    ${entry.snapshot.manifest} sha256:${ver.manifestSha256}`);
  for (const [name, meta] of Object.entries(ver.files)) {
    console.log(`  file:      ${name} sha256:${meta.sha256} (rows: ${meta.rows})`);
  }
  console.log(`intent:      ${result.intentPath}`);
  console.log(`rows:        ${result.queryResult.length}`);
  for (const row of result.queryResult) {
    const conflicts = Array.isArray(row.unresolved_conflict_ids) && row.unresolved_conflict_ids.length > 0
      ? row.unresolved_conflict_ids.join(', ')
      : 'none';
    console.log(`  - ${row.id} | license: ${row.license} | source: ${row.asserting_source} | unresolved_conflicts: ${conflicts}`);
  }
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`error: ${error.message}\n\n${USAGE}`);
  process.exit(1);
}

try {
  const result = runDemo3(options);
  if (options.json) {
    process.stdout.write(canonicalJson(result));
  } else {
    printReport(result);
  }
} catch (error) {
  console.error(error instanceof NotFoundError ? error.message : `error: ${error.message}`);
  process.exit(error instanceof NotFoundError ? 2 : 1);
}
