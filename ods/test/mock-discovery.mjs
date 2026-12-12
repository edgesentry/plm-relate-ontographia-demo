// In-memory stand-in for the ODS L4 Discovery Service (discovery-service/uasl
// at commit 69c8600f5089d7b4ce6d83489d538acea8d0c92e) used by the offline
// Stage 2 tests. It reproduces the observed HTTP contract of that service for
// the calls the demo makes:
//
//   GET  /api/v1/uasl            -> 200 {"service": "Uasl Discovery Service", "status": "ok"}
//   POST /api/v1/uasl/operations -> JSON-RPC 2.0
//     registerDomainApplication {registerDomainApp}  -> 200 {"result": {}}
//     updateDomainApplication   {updateDomainApp}    -> 200 {"result": {}}
//     findDomainApplication     {domainAppId}        -> 200 {"result": {"foundDomainApp": {...}}}
//     findDomainApplication of an unknown id -> 404 with body
//       [{"error": {"code": -32001, "message": "Domain application not found: <id>"}, "id": n, "jsonrpc": "2.0"}, 404]
//
// `failWith` forces every operations call to answer with that HTTP status.

import { createServer } from 'node:http';

/**
 * @returns {Promise<{ url: string, apps: Map<string, object>, failWith: number | null,
 *   calls: string[], close: () => Promise<void> }>}
 */
export async function startMockDiscovery() {
  const state = { apps: new Map(), failWith: null, calls: [] };
  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (request.method === 'GET' && pathname === '/api/v1/uasl') {
      return send(200, { service: 'Uasl Discovery Service', status: 'ok' });
    }
    if (request.method !== 'POST' || pathname !== '/api/v1/uasl/operations') {
      return send(404, { detail: 'not found', status: 404, title: 'Not Found', type: 'about:blank' });
    }
    let text = '';
    for await (const chunk of request) text += chunk;
    const rpc = JSON.parse(text);
    state.calls.push(rpc.method);
    if (state.failWith !== null) {
      return send(state.failWith, {
        error: { code: -32603, message: 'Internal error: forced by test' },
        id: rpc.id,
        jsonrpc: '2.0',
      });
    }
    const ok = (result) => send(200, { id: rpc.id, jsonrpc: '2.0', result });
    const params = rpc.params ?? {};
    if (rpc.method === 'registerDomainApplication') {
      state.apps.set(params.registerDomainApp.domainAppId, { ...params.registerDomainApp });
      return ok({});
    }
    if (rpc.method === 'updateDomainApplication') {
      const app = params.updateDomainApp;
      state.apps.set(app.domainAppId, { ...state.apps.get(app.domainAppId), ...app });
      return ok({});
    }
    if (rpc.method === 'findDomainApplication') {
      const app = state.apps.get(params.domainAppId);
      if (!app) {
        return send(404, [
          {
            error: { code: -32001, message: `Domain application not found: ${params.domainAppId}` },
            id: rpc.id,
            jsonrpc: '2.0',
          },
          404,
        ]);
      }
      return ok({ foundDomainApp: app });
    }
    return send(404, { error: { code: -32601, message: `Method not found: ${rpc.method}` }, id: rpc.id, jsonrpc: '2.0' });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    get apps() { return state.apps; },
    get calls() { return state.calls; },
    get failWith() { return state.failWith; },
    set failWith(value) { state.failWith = value; },
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}
