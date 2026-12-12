#!/usr/bin/env node
// Read-only HTTP server for the pinned ODS fixture files, used by the Stage 2
// container setup (ods/docker/compose.yaml). It serves GET/HEAD
// /fixtures/<path>.ttl from ods/fixtures/ and GET /healthz; anything else,
// including paths that escape ods/fixtures/, is 404.
//
//   node ods/docker/serve-fixtures.mjs [--port 8086] [--host 0.0.0.0]

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = resolve(HERE, '..', 'fixtures');

/**
 * @param {string} [root] Directory served under /fixtures/.
 * @returns {import('node:http').Server}
 */
export function createFixtureServer(root = FIXTURES_DIR) {
  const base = resolve(root);
  return createServer((request, response) => {
    const notFound = () => {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found\n');
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' });
      response.end();
      return;
    }
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname === '/healthz') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('ok\n');
      return;
    }
    if (!pathname.startsWith('/fixtures/') || !pathname.endsWith('.ttl')) return notFound();
    let relPath;
    try {
      relPath = decodeURIComponent(pathname.slice('/fixtures/'.length));
    } catch {
      return notFound();
    }
    const filePath = resolve(join(base, relPath));
    if (!filePath.startsWith(base + sep) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      return notFound();
    }
    response.writeHead(200, {
      'content-type': 'text/turtle; charset=utf-8',
      'content-length': statSync(filePath).size,
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(filePath).pipe(response);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const valueOf = (flag, fallback) => {
    const index = args.indexOf(flag);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const port = Number(valueOf('--port', '8086'));
  const host = valueOf('--host', '0.0.0.0');
  createFixtureServer().listen(port, host, () => {
    console.log(`serving ${FIXTURES_DIR} at http://${host}:${port}/fixtures/`);
  });
}
