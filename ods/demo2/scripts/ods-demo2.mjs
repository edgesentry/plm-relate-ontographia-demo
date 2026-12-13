#!/usr/bin/env node
// ODS Demo 2, Stage 1: one organization's dataset from the recorded catalog.
//
//   node ods/demo2/scripts/ods-demo2.mjs --dataset <id> [--json] [--catalog <path>]
//     [--verify-upstream-schema [--upstream-schema-url <url>]]
//
// Prints the dataset, the retrieved files with their SHA-256, the Lean PLM
// export validation result, and every document mismatch finding with its
// evidence file and line and the executed Cypher.
//
// Exit codes: 0 findings returned; 2 the dataset could not be resolved; 1 an
// operational error (bad arguments, digest mismatch, invalid export, or with
// --verify-upstream-schema a failed fetch, digest mismatch or validation).

import { canonicalJson } from '../../../src/farmbot/agent/canonical.mjs';
import { runStage1, UnresolvedError } from '../lib/run.mjs';
import { pinnedSchemaUrl } from '../lib/upstream.mjs';

const USAGE = `Usage: npm run ods:bom-check -- --dataset <id> [--json] [--catalog <path>]
                       [--verify-upstream-schema [--upstream-schema-url <url>]]

  --dataset <id>    Dataset id from ods/demo2/catalog/organizations.json,
                    e.g. org-a-farmbot
  --json            Print the full result object as JSON
  --catalog <path>  Use another organization catalog file
  --verify-upstream-schema
                    Fetch the pinned upstream lplm-schema.json at run time,
                    check its SHA-256 against the pin and validate every
                    entity against it; any failure exits 1 (needs network)
  --upstream-schema-url <url>
                    Fetch from another URL (digest is still the pin)`;

function parseArgs(argv) {
  const options = { datasetId: null, json: false, catalogPath: undefined, verify: false, url: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dataset' || argument === '--catalog' || argument === '--upstream-schema-url') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${argument} needs a value`);
      if (argument === '--dataset') options.datasetId = value;
      else if (argument === '--catalog') options.catalogPath = value;
      else options.url = value;
      index += 1;
    } else if (argument === '--json') {
      options.json = true;
    } else if (argument === '--verify-upstream-schema') {
      options.verify = true;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  if (!options.datasetId) throw new Error('--dataset is required');
  if (options.url !== undefined && !options.verify) {
    throw new Error('--upstream-schema-url needs --verify-upstream-schema');
  }
  return options;
}

function printReport(result) {
  const counts = Object.entries(result.export.entityCounts).map(([type, count]) => `${type} ${count}`);
  console.log(`dataset:       ${result.dataset} (${result.organization.name})`);
  console.log(`graph:         ${result.graph.path} sha256:${result.graph.sha256}`);
  console.log(`part sources:  ${result.partSources.path} sha256:${result.partSources.sha256}`);
  console.log(`lean plm:      ${result.export.path} sha256:${result.export.sha256}`);
  console.log('  validated:   demo schema (envelope, entities, evidence sidecar); references and evidence coverage');
  console.log(result.export.upstreamSchema
    ? `  upstream:    entities match the fetched lplm-schema.json (commit ${result.export.upstreamSchema.commit}, sha256:${result.export.upstreamSchema.sha256}, fetched from ${result.export.upstreamSchema.url})`
    : '  upstream:    not checked (offline; add --verify-upstream-schema)');
  console.log(`  entities:    ${counts.join(', ')}; evidence ${result.export.evidenceCount}`);
  console.log(`  not exported: ${result.export.notExported.join(', ')}`);
  console.log('');
  for (const rule of result.findings.rules) {
    console.log(`${rule.id}: ${rule.findingCount} findings - ${rule.title}`);
  }
  console.log('');
  for (const finding of result.findings.findings) {
    console.log(`${finding.id} [${finding.severity}]`);
    for (const evidence of finding.evidence) {
      const where = evidence.line === null ? evidence.sourceFile : `${evidence.sourceFile}:${evidence.line}`;
      console.log(`  evidence ${evidence.role}: ${where}`);
    }
    for (const query of finding.queries) {
      console.log(`  cypher (${query.intent}) params ${JSON.stringify(query.params)}`);
      console.log(query.cypher.split('\n').map((line) => `    ${line}`).join('\n'));
    }
  }
  console.log('');
  console.log('The findings list where documents disagree with their evidence; this tool does not decide which document is correct.');
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`error: ${error.message}\n\n${USAGE}`);
  process.exit(1);
}
try {
  const result = await runStage1({
    datasetId: options.datasetId,
    catalogPath: options.catalogPath,
    verifyUpstream: options.verify ? { url: options.url ?? pinnedSchemaUrl() } : false,
  });
  if (options.json) process.stdout.write(canonicalJson(result));
  else printReport(result);
} catch (error) {
  console.error(error instanceof UnresolvedError ? error.message : `error: ${error.message}`);
  process.exit(error instanceof UnresolvedError ? 2 : 1);
}
