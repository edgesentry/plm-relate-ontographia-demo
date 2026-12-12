#!/usr/bin/env node
// Register the static-catalog ODS services in a running ODS L4 Discovery
// Service, one domain application per service (see ods/lib/discovery.mjs for
// the payload). Idempotent: an id that is already registered is updated.
//
//   node ods/docker/seed.mjs --discovery-url http://localhost:8085 \
//     --fixtures-base-url http://localhost:8086/fixtures/
//
// --fixtures-base-url is the URL the demo client will later fetch the
// fixture files from (ods/docker/serve-fixtures.mjs). The seed waits up to
// --wait-seconds (default 120) for GET /api/v1/uasl to answer.
// Exit codes: 0 every service registered; 1 any failure.

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../lib/catalog.mjs';
import {
  HEALTH_PATH,
  discoveryRpc,
  domainApplicationsFor,
  safeHttpUrl,
} from '../lib/discovery.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const USAGE = `Usage: node ods/docker/seed.mjs --discovery-url <url> --fixtures-base-url <url> [--wait-seconds <n>]`;

function parseArgs(argv) {
  const options = { discoveryUrl: null, fixturesBaseUrl: null, waitSeconds: 120 };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = argv[++index];
    if (argument === '--discovery-url') options.discoveryUrl = value ?? null;
    else if (argument === '--fixtures-base-url') options.fixturesBaseUrl = value ?? null;
    else if (argument === '--wait-seconds') options.waitSeconds = Number(value);
    else throw new Error(`unknown argument: ${argument}`);
  }
  if (!safeHttpUrl(options.discoveryUrl) || !safeHttpUrl(options.fixturesBaseUrl) ||
      !Number.isFinite(options.waitSeconds) || options.waitSeconds < 0) {
    throw new Error(USAGE);
  }
  return options;
}

async function waitForHealth(discoveryUrl, waitSeconds) {
  const url = new URL(HEALTH_PATH, discoveryUrl);
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const body = await response.json();
      if (response.ok && body?.status === 'ok') return;
    } catch {
      // not up yet
    }
    if (Date.now() >= deadline) throw new Error(`Discovery Service not healthy at ${url.href}`);
    await new Promise((done) => setTimeout(done, 1000));
  }
}

try {
  const options = parseArgs(process.argv.slice(2));
  await waitForHealth(options.discoveryUrl, options.waitSeconds);
  const apps = domainApplicationsFor(loadCatalog(join(ROOT, 'ods', 'catalog', 'static-catalog.json')), {
    fixturesBaseUrl: options.fixturesBaseUrl,
    root: ROOT,
  });
  for (const app of apps) {
    const existing = await discoveryRpc(options.discoveryUrl, 'findDomainApplication', {
      domainAppId: app.domainAppId,
    });
    if (existing.notFound) {
      await discoveryRpc(options.discoveryUrl, 'registerDomainApplication', { registerDomainApp: app });
      console.log(`registered: ${app.domainAppId}`);
    } else {
      await discoveryRpc(options.discoveryUrl, 'updateDomainApplication', { updateDomainApp: app });
      console.log(`updated:    ${app.domainAppId}`);
    }
  }
  console.log(`seeded ${apps.length} services into ${options.discoveryUrl}`);
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exit(1);
}
