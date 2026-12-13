#!/usr/bin/env node
// ODS Demo 2, Stage 2: two organizations and an explicit part-ID mapping.
//
//   node ods/demo2/scripts/ods-demo2-stage2.mjs --comparison <id> [--json [--full]] [--catalog <path>]
//
// Prints both organizations' retrieved files with their SHA-256, the mapping
// table, the derived graph digest, and every cross-organization discrepancy
// with its evidence file and line and the executed Cypher.
//
// Exit codes: 0 discrepancies returned; 1 an operational error (bad
// arguments, a digest mismatch on any input or on the derived graph, an
// invalid export); 2 a catalog entry, file or mapped part could not be
// resolved; 3 the mapping table is malformed, conflicting, duplicated or
// ambiguous.

import { canonicalJson } from '../../../src/farmbot/agent/canonical.mjs';
import { exitCodeFor, EXIT, runStage2 } from '../lib/stage2.mjs';

const USAGE = 'Usage: npm run ods:bom-check:two-org -- --comparison <id> [--json [--full]] [--catalog <path>]\n\n'
  + '  --comparison <id>  Comparison id from ods/demo2/catalog/organizations.json, e.g. org-a-vs-org-b\n'
  + '  --json             Print the result as JSON (digests only for the derived graph and per-organization findings)\n'
  + '  --full             With --json, also print the derived graph body and both organizations\' findings\n'
  + '  --catalog <path>   Use another organization catalog file\n\n'
  + 'Exit codes: 0 ok; 1 digest mismatch, invalid export or bad arguments; 2 unresolved; 3 mapping conflict';

function parseArgs(argv) {
  const options = { comparisonId: null, json: false, full: false, catalogPath: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--comparison' || argument === '--catalog') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(argument + ' needs a value');
      if (argument === '--comparison') options.comparisonId = value;
      else options.catalogPath = value;
      index += 1;
    } else if (argument === '--json') options.json = true;
    else if (argument === '--full') options.full = true;
    else throw new Error('unknown argument: ' + argument);
  }
  if (!options.comparisonId) throw new Error('--comparison is required');
  if (options.full && !options.json) throw new Error('--full needs --json');
  return options;
}

function printReport(result) {
  console.log('comparison:    ' + result.comparison);
  for (const org of result.organizations) {
    console.log(org.organization.id + ':         ' + org.dataset + ' (' + org.organization.name + ')');
    console.log('  graph:       ' + org.graph.path + ' sha256:' + org.graph.sha256);
    console.log('  part sources: ' + org.partSources.path + ' sha256:' + org.partSources.sha256);
    console.log('  lean plm:    ' + org.export.path + ' sha256:' + org.export.sha256);
    console.log('  findings:    ' + Object.entries(org.findings.ruleCounts).map(([rule, count]) => rule + ' ' + count).join(', '));
  }
  console.log('mapping:       ' + result.mapping.path + ' sha256:' + result.mapping.sha256 + ' (' + result.mapping.entries + ' entries)');
  console.log('derived graph: sha256:' + result.derivedGraph.sha256 + ' matches the catalog pin (' + result.derivedGraph.nodes + ' nodes, ' + result.derivedGraph.edges + ' edges)');
  console.log('rules:         ' + result.ruleHandling.note);
  console.log('');
  for (const item of result.discrepancies) {
    console.log(item.id + ' [' + item.kind + (item.rule ? ' ' + item.rule : '') + ']');
    console.log('  ' + item.text);
    for (const evidence of item.evidence) {
      const where = evidence.line === null ? evidence.sourceFile : evidence.sourceFile + ':' + evidence.line;
      console.log('  evidence ' + (evidence.organization ?? 'mapping') + ' ' + evidence.role + ': ' + where);
    }
    for (const query of item.queries) {
      console.log('  cypher ' + query.organization + ' (' + query.intent + ') params ' + JSON.stringify(query.params));
      console.log(query.cypher.split('\n').map((line) => '    ' + line).join('\n'));
    }
  }
  console.log('');
  console.log('The list shows where the two organizations\' documents disagree, with evidence; this tool does not decide which document is correct.');
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error('error: ' + error.message + '\n\n' + USAGE);
  process.exit(EXIT.error);
}
try {
  const result = await runStage2({ comparisonId: options.comparisonId, catalogPath: options.catalogPath });
  if (options.json) {
    const output = { ...result, derivedGraph: { ...result.derivedGraph } };
    if (!options.full) {
      delete output.derivedGraph.graph;
      delete output.perOrganizationFindings;
    }
    process.stdout.write(canonicalJson(output));
  } else printReport(result);
} catch (error) {
  const code = exitCodeFor(error);
  console.error(code === EXIT.unresolved ? error.message : 'error: ' + error.message);
  process.exit(code);
}
