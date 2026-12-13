#!/usr/bin/env node
// ODS Demo 1, Stage 1 (offline): one command over recorded ODS fixtures.
//
//   node ods/scripts/ods-demo.mjs --service <serviceId> --intent <path> [--json]
//     [--discovery-url <url>]
//
// Stage 2: with --discovery-url the service is found through a running ODS
// L4 Discovery Service (see ods/docker/compose.yaml) instead of the static
// catalog; the answer rows and executed Cypher are the same.
//
// Steps: catalog resolve -> Aspect Model load (sha256) -> Intent compile
// (rejection names the unknown term) -> Relate WASM execute on the pinned
// sample graph -> answer rows, executed Cypher with params, source Aspect
// Model file with sha256, graph sha256.
//
// Exit codes: 0 the run answered; 2 the service could not be resolved; 3 the
// Intent was rejected; 1 an operational error (bad arguments, missing files,
// digest mismatch, unreachable Discovery Service or HTTP error).

import { runDemo } from '../lib/run.mjs';

const USAGE = `Usage: npm run ods:samm-query -- --service <serviceId> --intent <intentFile> [--json]
         [--discovery-url <url>]

  --service <serviceId>  Service instance IRI from ods/catalog/static-catalog.json
  --intent <path>         Intent JSON file (repo-relative or absolute), e.g.
                          ods/intents/uasl-landing-ports.json
  --json                  Print the full result object as JSON
  --discovery-url <url>   Stage 2: find the service through this ODS L4
                          Discovery Service (e.g. http://localhost:8085)
                          instead of the static catalog

Example:
  npm run ods:samm-query -- --service "http://www.uasl.com/instance#UaslServiceProd" \\
    --intent ods/intents/uasl-landing-ports.json`;

function parseArgs(argv) {
  const options = { serviceId: null, intentPath: null, json: false, discoveryUrl: null };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--service') {
      options.serviceId = argv[++index] ?? null;
    } else if (argument === '--intent') {
      options.intentPath = argv[++index] ?? null;
    } else if (argument === '--discovery-url') {
      options.discoveryUrl = argv[++index] ?? null;
      if (!options.discoveryUrl) throw new Error('--discovery-url needs a value');
    } else if (argument === '--json') {
      options.json = true;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return options;
}

function printReport(result) {
  const indent = (text) => text.split('\n').map((line) => `  ${line}`).join('\n');
  console.log(`service:        ${result.serviceId}`);
  if (result.discovery) {
    console.log(`discovery:      ${result.discovery.url}`);
    console.log(`instance file:  ${result.discovery.instanceUrl}`);
    console.log(`api file:       ${result.discovery.apiUrl}`);
  }
  console.log(`aspect urn:     ${result.aspectUrn}`);
  console.log(`aspect model:   ${result.aspectModelPath}`);
  console.log(`model sha256:   ${result.aspectModelSha256}`);
  console.log(`intent:         ${result.intentPath}`);
  console.log(`executed cypher:`);
  console.log(indent(result.executedCypher));
  console.log(`params:         ${JSON.stringify(result.params)}`);
  console.log(`sample graph:   ${result.graphPath}`);
  console.log(`graph sha256:   ${result.graphSha256}`);
  console.log(`answer rows:    ${result.rows.length}`);
  for (const row of result.rows) {
    const cells = Object.keys(row)
      .sort()
      .map((key) => `${key}=${row[key]}`)
      .join('  ');
    console.log(`  ${cells}`);
  }
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (!options.serviceId || !options.intentPath) {
    console.error(USAGE);
    process.exit(1);
  }
  const result = await runDemo({
    serviceId: options.serviceId,
    intentPath: options.intentPath,
    discoveryUrl: options.discoveryUrl,
  });

  if (result.status === 'unresolved') {
    console.log(`unresolved: ${result.serviceId}: ${result.reason}`);
    process.exit(2);
  }
  if (result.status === 'rejected') {
    console.log(`rejected: ${result.error}`);
    process.exit(3);
  }
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printReport(result);
  }
  process.exit(0);
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exit(1);
}
