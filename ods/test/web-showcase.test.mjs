import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadOntographia } from '@edgesentry/ontographia-wasm';
import initRelate, { RelateDb } from '@relate/relate-wasm';

import { INTENT_FILES } from '../../src/farmbot/agent/checks.mjs';
import { REPO_ROOT } from '../demo3/lib/run.mjs';

const ONTOGRAPHIA_WASM = join(
  REPO_ROOT,
  'node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm',
);
const RELATE_WASM = join(
  REPO_ROOT,
  'node_modules/@relate/relate-wasm/relate_bg.wasm',
);

let relateInitPromise = null;
async function getRelateBindings() {
  relateInitPromise ??= initRelate({ module_or_path: readFileSync(RELATE_WASM) });
  await relateInitPromise;
  return {
    openRelateDb: () => new RelateDb(),
    executeWire: (db, query, params) =>
      JSON.parse(db.execute(query, params === null ? null : JSON.stringify(params))),
  };
}

test('package.json defines descriptive ODS CLI scripts and removes legacy ods:demo* scripts', () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const scripts = pkg.scripts ?? {};

  assert.equal(scripts['ods:samm-query'], 'node ods/scripts/ods-demo.mjs');
  assert.equal(scripts['ods:bom-check'], 'node ods/demo2/scripts/ods-demo2.mjs');
  assert.equal(
    scripts['ods:bom-check:two-org'],
    'node ods/demo2/scripts/ods-demo2-stage2.mjs',
  );
  assert.equal(scripts['ods:priora-query'], 'node ods/demo3/scripts/ods-demo3.mjs');

  for (const legacy of ['ods:demo', 'ods:demo2', 'ods:demo2:stage2', 'ods:demo3']) {
    assert.equal(
      Object.hasOwn(scripts, legacy),
      false,
      `legacy script "${legacy}" must be removed from package.json`,
    );
  }
});

test('ODS CLI scripts contain no stale ods:demo* command references', () => {
  const files = [
    'ods/scripts/ods-demo.mjs',
    'ods/demo2/scripts/ods-demo2.mjs',
    'ods/demo2/scripts/ods-demo2-stage2.mjs',
    'ods/demo3/scripts/ods-demo3.mjs',
  ];
  for (const rel of files) {
    const text = readFileSync(join(REPO_ROOT, rel), 'utf8');
    assert.doesNotMatch(
      text,
      /ods:demo(?:2(?::stage2)?|3)?\b/,
      `stale ods:demo* reference found in ${rel}`,
    );
  }
});

test('Demo 1 browser runner compiles valid SAMM Intent and rejects unknown-term Intent', async () => {
  const { runDemo1Browser } = await import('../../src/ods/demo1-runner.mjs');
  const engine = await loadOntographia(readFileSync(ONTOGRAPHIA_WASM));
  const relate = await getRelateBindings();

  const aspectTtl = readFileSync(
    join(REPO_ROOT, 'ods/fixtures/sdk-for-semantics/UASL_AspectModel/UASL_AspectModel.ttl'),
    'utf8',
  );
  const sampleGraphBytes = new Uint8Array(
    readFileSync(join(REPO_ROOT, 'ods/graph/uasl-sample.graph.json')),
  );
  const sampleGraphSidecar = readFileSync(
    join(REPO_ROOT, 'ods/graph/uasl-sample.graph.json.sha256'),
    'utf8',
  );
  const validIntent = JSON.parse(
    readFileSync(join(REPO_ROOT, 'ods/intents/uasl-landing-ports.json'), 'utf8'),
  );
  const unknownIntent = JSON.parse(
    readFileSync(join(REPO_ROOT, 'ods/intents/uasl-unknown-term.json'), 'utf8'),
  );

  const okResult = await runDemo1Browser({
    engine,
    aspectTtl,
    aspectHint: 'UASL_AspectModel.ttl',
    intent: validIntent,
    sampleGraphBytes,
    sampleGraphSidecar,
    relate,
  });
  assert.equal(okResult.status, 'ok');
  assert.match(okResult.aspectModelSha256, /^[0-9a-f]{64}$/);
  assert.match(okResult.sampleGraphSha256, /^[0-9a-f]{64}$/);
  assert.match(okResult.executedCypher, /\$param_0/);
  assert.equal(okResult.rows.length, 2);
  assert.ok(okResult.rows.some((row) => row.port_name === 'South Heliport'));

  const rejectedResult = await runDemo1Browser({
    engine,
    aspectTtl,
    aspectHint: 'UASL_AspectModel.ttl',
    intent: unknownIntent,
  });
  assert.equal(rejectedResult.status, 'rejected');
  assert.match(rejectedResult.error, /landsAt/);
});

test('Demo 1 browser runner rejects a sample graph whose .sha256 sidecar does not match', async () => {
  const { runDemo1Browser } = await import('../../src/ods/demo1-runner.mjs');
  const engine = await loadOntographia(readFileSync(ONTOGRAPHIA_WASM));
  const aspectTtl = readFileSync(
    join(REPO_ROOT, 'ods/fixtures/sdk-for-semantics/UASL_AspectModel/UASL_AspectModel.ttl'),
    'utf8',
  );
  const intent = JSON.parse(
    readFileSync(join(REPO_ROOT, 'ods/intents/uasl-landing-ports.json'), 'utf8'),
  );
  const sampleGraphBytes = new Uint8Array(
    readFileSync(join(REPO_ROOT, 'ods/graph/uasl-sample.graph.json')),
  );
  const sampleGraphSidecar = readFileSync(
    join(REPO_ROOT, 'ods/graph/uasl-sample.graph.json.sha256'),
    'utf8',
  );
  const relate = {
    openRelateDb() {
      throw new Error('relate must not be opened');
    },
  };
  const baseOptions = {
    engine,
    aspectTtl,
    aspectHint: 'UASL_AspectModel.ttl',
    intent,
    relate,
  };

  await assert.rejects(
    runDemo1Browser({
      ...baseOptions,
      sampleGraphBytes,
      sampleGraphSidecar: `sha256:${'0'.repeat(64)}`,
    }),
    /sample graph digest mismatch/,
  );

  const tamperedBytes = new Uint8Array(sampleGraphBytes);
  tamperedBytes[0] ^= 0x01;
  await assert.rejects(
    runDemo1Browser({
      ...baseOptions,
      sampleGraphBytes: tamperedBytes,
      sampleGraphSidecar,
    }),
    /sample graph digest mismatch/,
  );

  await assert.rejects(
    runDemo1Browser({
      ...baseOptions,
      sampleGraphBytes,
      sampleGraphSidecar: 'garbage',
    }),
    /sidecar is malformed/,
  );
});

test('Demo 2 browser runner executes Stage 1 BOM/BOP checks and Stage 2 two-org comparison', async () => {
  const { runDemo2Stage1Browser, runDemo2Stage2Browser } = await import(
    '../../src/ods/demo2-runner.mjs'
  );
  const engine = await loadOntographia(readFileSync(ONTOGRAPHIA_WASM));
  const relate = await getRelateBindings();

  const catalog = JSON.parse(
    readFileSync(join(REPO_ROOT, 'ods/demo2/catalog/organizations.json'), 'utf8'),
  );
  const orgAEntry = catalog.datasets.find((d) => d.id === 'org-a-farmbot');
  const orgBEntry = catalog.datasets.find((d) => d.id === 'org-b-farmbot');
  const comparison = catalog.comparisons.find((c) => c.id === 'org-a-vs-org-b');

  const ontology = readFileSync(join(REPO_ROOT, 'farmbot/ontology/farmbot.linkml.yaml'), 'utf8');
  const checks = Object.fromEntries(
    INTENT_FILES.map((file) => [
      file,
      JSON.parse(readFileSync(join(REPO_ROOT, 'farmbot/checks', file), 'utf8')),
    ]),
  );
  const partsIntent = JSON.parse(
    readFileSync(join(REPO_ROOT, 'ods/demo2/intents/stage2-parts.json'), 'utf8'),
  );

  const orgASeedBytes = new Uint8Array(readFileSync(join(REPO_ROOT, orgAEntry.distributions.graph.path)));
  const orgAPartSourcesBytes = new Uint8Array(
    readFileSync(join(REPO_ROOT, orgAEntry.distributions.partSources.path)),
  );
  const orgBSeedBytes = new Uint8Array(readFileSync(join(REPO_ROOT, orgBEntry.distributions.graph.path)));
  const orgBPartSourcesBytes = new Uint8Array(
    readFileSync(join(REPO_ROOT, orgBEntry.distributions.partSources.path)),
  );
  const orgAExportBytes = new Uint8Array(
    readFileSync(join(REPO_ROOT, orgAEntry.distributions.export.path)),
  );
  const orgBExportBytes = new Uint8Array(
    readFileSync(join(REPO_ROOT, orgBEntry.distributions.export.path)),
  );
  const mappingBytes = new Uint8Array(readFileSync(join(REPO_ROOT, comparison.mapping.path)));

  const stage1 = await runDemo2Stage1Browser({
    engine,
    relate,
    ontology,
    checks,
    seedBytes: orgASeedBytes,
    expectedSeedSha256: orgAEntry.distributions.graph.sha256,
    partSourcesBytes: orgAPartSourcesBytes,
    expectedPartSourcesSha256: orgAEntry.distributions.partSources.sha256,
  });
  assert.equal(stage1.seedSha256, orgAEntry.distributions.graph.sha256);
  assert.ok(stage1.findings.findings.length > 0);

  const stage2Options = {
    engine,
    relate,
    ontology,
    checks,
    partsIntent,
    orgA: {
      id: orgAEntry.organization.id,
      dataset: orgAEntry.id,
      seedBytes: orgASeedBytes,
      expectedSeedSha256: orgAEntry.distributions.graph.sha256,
      partSourcesBytes: orgAPartSourcesBytes,
      partSourcesSha256: orgAEntry.distributions.partSources.sha256,
      exportBytes: orgAExportBytes,
      exportSha256: orgAEntry.distributions.export.sha256,
    },
    orgB: {
      id: orgBEntry.organization.id,
      dataset: orgBEntry.id,
      seedBytes: orgBSeedBytes,
      expectedSeedSha256: orgBEntry.distributions.graph.sha256,
      partSourcesBytes: orgBPartSourcesBytes,
      partSourcesSha256: orgBEntry.distributions.partSources.sha256,
      exportBytes: orgBExportBytes,
      exportSha256: orgBEntry.distributions.export.sha256,
    },
    mappingPath: comparison.mapping.path,
    mappingBytes,
    expectedMappingSha256: comparison.mapping.sha256,
    expectedDerivedSha256: comparison.derivedGraph.sha256,
  };
  const stage2 = await runDemo2Stage2Browser(stage2Options);
  assert.equal(stage2.derivedGraphSha256, comparison.derivedGraph.sha256);
  assert.ok(stage2.discrepancyCounts.QuantityDifference > 0);
  assert.ok(stage2.discrepancyCounts.AbsenceDifference > 0);
  assert.ok(stage2.discrepancyCounts.UnmappedPart > 0);

  const flippedStage1PartSources = new Uint8Array(orgAPartSourcesBytes);
  flippedStage1PartSources[0] ^= 0x01;
  await assert.rejects(
    runDemo2Stage1Browser({
      engine,
      relate,
      ontology,
      checks,
      seedBytes: orgASeedBytes,
      expectedSeedSha256: orgAEntry.distributions.graph.sha256,
      partSourcesBytes: flippedStage1PartSources,
      expectedPartSourcesSha256: orgAEntry.distributions.partSources.sha256,
    }),
    /digest mismatch/,
  );

  const flippedOrgAPartSources = new Uint8Array(orgAPartSourcesBytes);
  flippedOrgAPartSources[0] ^= 0x01;
  await assert.rejects(
    runDemo2Stage2Browser({
      ...stage2Options,
      orgA: { ...stage2Options.orgA, partSourcesBytes: flippedOrgAPartSources },
    }),
    /org-a part-sources/,
  );

  const flippedOrgBExport = new Uint8Array(orgBExportBytes);
  flippedOrgBExport[0] ^= 0x01;
  await assert.rejects(
    runDemo2Stage2Browser({
      ...stage2Options,
      orgB: { ...stage2Options.orgB, exportBytes: flippedOrgBExport },
    }),
    /org-b export/,
  );
});

test('ODS asset plugin emits the Stage 2 export fixtures', async () => {
  const { ODS_ASSET_FILES } = await import('../../scripts/vite-plugin-ods-assets.mjs');
  const orgAExport = ODS_ASSET_FILES.find(
    (asset) => asset.output === 'ods/fixtures/demo2/org-a/farmbot.lplm.json',
  );
  const orgBExport = ODS_ASSET_FILES.find(
    (asset) => asset.output === 'ods/fixtures/demo2/org-b/farmbot.lplm.json',
  );
  assert.equal(orgAExport.source, 'ods/demo2/datasets/org-a/farmbot.lplm.json');
  assert.equal(orgBExport.source, 'ods/demo2/datasets/org-b/farmbot.lplm.json');
});

test('Demo 3 browser runner searches catalog and verifies/rejects snapshot digests via Web Crypto', async () => {
  const { searchCatalogBrowser, verifySnapshotBrowser } = await import(
    '../../src/ods/demo3-runner.mjs'
  );
  const catalog = JSON.parse(
    readFileSync(join(REPO_ROOT, 'ods/demo3/fixtures/catalog.json'), 'utf8'),
  );

  const found = searchCatalogBrowser(catalog, 'SO-101');
  assert.equal(found.ok, true);
  assert.equal(found.entry.id, 'so101-public');
  assert.equal(found.entry.license, 'Apache-2.0');
  assert.ok(found.entry.publisher?.name);
  assert.ok(found.entry.retrievedAt);

  const missing = searchCatalogBrowser(catalog, 'unknown-robot-xyz');
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /not found/i);

  const snapDir = join(REPO_ROOT, found.entry.snapshot.dir);
  const manifestBytes = new Uint8Array(readFileSync(join(snapDir, 'manifest.json')));
  const fetchFileBytes = async (fileName) => new Uint8Array(readFileSync(join(snapDir, fileName)));

  const okVerify = await verifySnapshotBrowser({
    entry: found.entry,
    manifestBytes,
    fetchFileBytes,
  });
  assert.equal(okVerify.ok, true);
  assert.equal(okVerify.manifestSha256, found.entry.snapshot.manifestSha256);
  assert.ok(okVerify.files['nodes.parquet']);
  assert.ok(okVerify.files['edges.parquet']);
  assert.ok(okVerify.files['conflicts.parquet']);

  const tamperedVerify = await verifySnapshotBrowser({
    entry: found.entry,
    manifestBytes,
    fetchFileBytes,
    tamperFile: 'nodes.parquet',
  });
  assert.equal(tamperedVerify.ok, false);
  assert.equal(tamperedVerify.stage, 'digest-mismatch');
  assert.equal(tamperedVerify.fileName, 'nodes.parquet');
  assert.notEqual(tamperedVerify.actual, tamperedVerify.expected);
});

test('/ods/ Vite build emits dist/ods/index.html and byte-identical static fixture assets', async () => {
  const { build } = await import('vite');
  const { ODS_ASSET_FILES } = await import('../../scripts/vite-plugin-ods-assets.mjs');
  const outDir = mkdtempSync(join(tmpdir(), 'ods-vite-build-'));
  try {
    await build({
      root: REPO_ROOT,
      logLevel: 'silent',
      build: {
        outDir,
        emptyOutDir: true,
      },
    });

    const odsHtmlPath = join(outDir, 'ods/index.html');
    assert.ok(existsSync(odsHtmlPath), 'ods/index.html must be emitted by Vite build');
    const html = readFileSync(odsHtmlPath, 'utf8');
    assert.match(html, /<script[^>]+type="module"/);

    for (const asset of ODS_ASSET_FILES) {
      const emittedPath = join(outDir, asset.output);
      assert.ok(existsSync(emittedPath), `missing emitted ODS asset: ${asset.output}`);
      const expectedBytes = readFileSync(join(REPO_ROOT, asset.source));
      const actualBytes = readFileSync(emittedPath);
      assert.equal(
        Buffer.compare(actualBytes, expectedBytes),
        0,
        `emitted asset ${asset.output} differs from ${asset.source}`,
      );
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('ODS stylesheet limits aggressive word-breaking to long-token code/pre elements and keeps table headers single-line', () => {
  const css = readFileSync(join(REPO_ROOT, 'src/ods/styles.css'), 'utf8');

  const thRule = css.match(/\.ods-table\s+th\s*\{([^}]*)\}/);
  assert.ok(thRule, 'expected .ods-table th rule in src/ods/styles.css');
  assert.match(thRule[1], /white-space:\s*nowrap/);
  assert.doesNotMatch(
    css,
    /@media[^{]*\{[\s\S]*?\.ods-table\s+th\s*\{[^}]*white-space:\s*normal/,
    'mobile media query must not override .ods-table th to white-space: normal',
  );

  for (const tdRule of css.matchAll(/(?:^|\n)\s*\.ods-table\s+td\s*\{([^}]*)\}/g)) {
    assert.doesNotMatch(
      tdRule[1],
      /overflow-wrap:\s*anywhere|word-break:\s*break-(?:all|word)/,
      '.ods-table td must not apply aggressive wrapping to all cells',
    );
  }

  const tdCodeRule = css.match(/\.ods-table\s+td\s+code\s*\{([^}]*)\}/);
  assert.ok(tdCodeRule, 'expected .ods-table td code rule in src/ods/styles.css');
  assert.match(tdCodeRule[1], /overflow-wrap:\s*anywhere/);
  assert.match(tdCodeRule[1], /word-break:\s*break-all/);

  const preRule = css.match(/\.ods-panel\s+pre\s*\{([^}]*)\}/);
  assert.ok(preRule, 'expected .ods-panel pre rule in src/ods/styles.css');
  assert.match(preRule[1], /white-space:\s*pre-wrap/);
  assert.match(preRule[1], /overflow-wrap:\s*anywhere/);
});

test('Demo 2 Stage 1 and Stage 2 handlers mutually clear the opposite stage state', () => {
  const appSource = readFileSync(join(REPO_ROOT, 'src/ods/App.tsx'), 'utf8');

  const stage1Match = appSource.match(
    /const\s+runDemo2Stage1\s*=\s*useCallback\(async\s*\(\)\s*=>\s*\{([\s\S]*?)try\s*\{/,
  );
  assert.ok(stage1Match, 'expected runDemo2Stage1 handler preamble in src/ods/App.tsx');
  assert.match(
    stage1Match[1],
    /setDemo2Stage2\(null\)/,
    'runDemo2Stage1 must clear demo2Stage2 state before running',
  );

  const stage2Match = appSource.match(
    /const\s+runDemo2Stage2\s*=\s*useCallback\(async\s*\(\)\s*=>\s*\{([\s\S]*?)try\s*\{/,
  );
  assert.ok(stage2Match, 'expected runDemo2Stage2 handler preamble in src/ods/App.tsx');
  assert.match(
    stage2Match[1],
    /setDemo2Stage1\(null\)/,
    'runDemo2Stage2 must clear demo2Stage1 state before running',
  );
});

test('ODS page title, heading, and subtitle present Ontographia & Priora as independent OSS without restricted terms', () => {
  const html = readFileSync(join(REPO_ROOT, 'ods/index.html'), 'utf8');
  const appSource = readFileSync(join(REPO_ROOT, 'src/ods/App.tsx'), 'utf8');

  assert.match(html, /Ontographia/);
  assert.match(html, /Priora/);
  assert.match(appSource, /Ontographia/);
  assert.match(appSource, /Priora/);
  assert.match(appSource, /Independent OSS/);
  assert.match(appSource, /work alongside/);
  assert.match(appSource, /aria-label="Ontographia and Priora Demos"/);

  for (const [label, content] of [
    ['ods/index.html', html],
    ['src/ods/App.tsx', appSource],
  ]) {
    assert.doesNotMatch(
      content,
      /ODS Showcase/,
      `${label} must not contain "ODS Showcase"`,
    );
    assert.doesNotMatch(
      content,
      /\b(?:based on|compliant|conformant|certified)\b/i,
      `${label} must not contain restricted ODS FAQ terms`,
    );
  }
});
