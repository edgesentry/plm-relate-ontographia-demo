// Copy the committed ODS Demo 1-3 fixture files next to the /ods/ entry at
// build time and serve the exact same bytes from the Vite dev server.
//
// The /ods/ showcase fetches these files and verifies SHA-256 digests in the
// browser via Web Crypto, so emitted bytes must stay byte-identical to their
// committed sources without duplicating them under public/.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INTENT_FILES } from '../src/farmbot/agent/checks.mjs';

const CHECK_ASSETS = INTENT_FILES.map((file) => ({
  source: `farmbot/checks/${file}`,
  output: `ods/fixtures/demo2/checks/${file}`,
  contentType: 'application/json; charset=utf-8',
}));

/** @type {Array<{ source: string, output: string, contentType: string }>} */
export const ODS_ASSET_FILES = [
  // Demo 1 fixtures
  {
    source: 'ods/catalog/static-catalog.json',
    output: 'ods/fixtures/demo1/static-catalog.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/fixtures/sdk-for-semantics/UASL_AspectModel/UASL_AspectModel.ttl',
    output: 'ods/fixtures/demo1/UASL_AspectModel.ttl',
    contentType: 'text/turtle; charset=utf-8',
  },
  {
    source: 'ods/intents/uasl-landing-ports.json',
    output: 'ods/fixtures/demo1/uasl-landing-ports.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/intents/uasl-unknown-term.json',
    output: 'ods/fixtures/demo1/uasl-unknown-term.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/graph/uasl-sample.graph.json',
    output: 'ods/fixtures/demo1/uasl-sample.graph.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/graph/uasl-sample.graph.json.sha256',
    output: 'ods/fixtures/demo1/uasl-sample.graph.json.sha256',
    contentType: 'text/plain; charset=utf-8',
  },

  // Demo 2 fixtures
  {
    source: 'ods/demo2/catalog/organizations.json',
    output: 'ods/fixtures/demo2/organizations.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'farmbot/ontology/farmbot.linkml.yaml',
    output: 'ods/fixtures/demo2/farmbot.linkml.yaml',
    contentType: 'text/yaml; charset=utf-8',
  },
  {
    source: 'farmbot/dist/farmbot.seed.json',
    output: 'ods/fixtures/demo2/org-a/farmbot.seed.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'farmbot/dist/farmbot.part-sources.json',
    output: 'ods/fixtures/demo2/org-a/farmbot.part-sources.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo2/datasets/org-b/farmbot.seed.json',
    output: 'ods/fixtures/demo2/org-b/farmbot.seed.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo2/datasets/org-b/farmbot.part-sources.json',
    output: 'ods/fixtures/demo2/org-b/farmbot.part-sources.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo2/datasets/org-a/farmbot.lplm.json',
    output: 'ods/fixtures/demo2/org-a/farmbot.lplm.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo2/datasets/org-b/farmbot.lplm.json',
    output: 'ods/fixtures/demo2/org-b/farmbot.lplm.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo2/mappings/org-a-to-org-b.parts.json',
    output: 'ods/fixtures/demo2/org-a-to-org-b.parts.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo2/intents/stage2-parts.json',
    output: 'ods/fixtures/demo2/stage2-parts.json',
    contentType: 'application/json; charset=utf-8',
  },
  ...CHECK_ASSETS,

  // Demo 3 fixtures (catalog, intent, pre-generated priora v0.1.8 artifact, manifest + parquet)
  {
    source: 'ods/demo3/fixtures/catalog.json',
    output: 'ods/fixtures/demo3/catalog.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo3/fixtures/intents/so101-datasets.json',
    output: 'ods/fixtures/demo3/so101-datasets.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo3/fixtures/so101-query-result.json',
    output: 'ods/fixtures/demo3/so101-query-result.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo3/fixtures/snapshots/so101-public/manifest.json',
    output: 'ods/fixtures/demo3/snapshots/so101-public/manifest.json',
    contentType: 'application/json; charset=utf-8',
  },
  {
    source: 'ods/demo3/fixtures/snapshots/so101-public/nodes.parquet',
    output: 'ods/fixtures/demo3/snapshots/so101-public/nodes.parquet',
    contentType: 'application/octet-stream',
  },
  {
    source: 'ods/demo3/fixtures/snapshots/so101-public/edges.parquet',
    output: 'ods/fixtures/demo3/snapshots/so101-public/edges.parquet',
    contentType: 'application/octet-stream',
  },
  {
    source: 'ods/demo3/fixtures/snapshots/so101-public/conflicts.parquet',
    output: 'ods/fixtures/demo3/snapshots/so101-public/conflicts.parquet',
    contentType: 'application/octet-stream',
  },
  {
    source: 'ods/demo3/fixtures/snapshots/so101-public/search-index.parquet',
    output: 'ods/fixtures/demo3/snapshots/so101-public/search-index.parquet',
    contentType: 'application/octet-stream',
  },
];

const ASSET_BY_URL = new Map(ODS_ASSET_FILES.map((asset) => [`/${asset.output}`, asset]));

export function odsAssets() {
  let root = process.cwd();

  return {
    name: 'ods-assets',
    configResolved(config) {
      root = config.root;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = (request.url ?? '').split('?')[0];
        const asset = ASSET_BY_URL.get(path);
        if (!asset) {
          next();
          return;
        }
        try {
          const bytes = readFileSync(resolve(root, asset.source));
          response.statusCode = 200;
          response.setHeader('Content-Type', asset.contentType);
          response.setHeader('Content-Length', String(bytes.length));
          response.setHeader('Cache-Control', 'no-store');
          response.end(bytes);
        } catch (error) {
          next(error);
        }
      });
    },
    generateBundle() {
      for (const asset of ODS_ASSET_FILES) {
        const bytes = readFileSync(resolve(root, asset.source));
        this.emitFile({ type: 'asset', fileName: asset.output, source: bytes });
      }
    },
  };
}
