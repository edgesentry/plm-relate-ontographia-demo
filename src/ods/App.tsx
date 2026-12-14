import { useCallback, useEffect, useState } from 'react';
import { loadOntographia, type Ontographia } from '../lib/ontographia';
import { INTENT_FILES } from '../farmbot/agent/checks.mjs';
import { runDemo1Browser } from './demo1-runner.mjs';
import { runDemo2Stage1Browser, runDemo2Stage2Browser } from './demo2-runner.mjs';
import {
  DEFAULT_LIVE_POINTER_URL,
  runDemo3LiveBrowser,
  searchCatalogBrowser,
  verifySnapshotBrowser,
} from './demo3-runner.mjs';

type TabId = 'demo1' | 'demo2' | 'demo3';

type EngineState =
  | { status: 'loading' }
  | { status: 'ready'; engine: Ontographia }
  | { status: 'error'; detail: string };

interface Demo1Result {
  status: 'ok' | 'rejected';
  intentLabel: string;
  aspectModelSha256: string;
  executedCypher?: string;
  params?: Record<string, unknown>;
  columns?: string[];
  rows?: Record<string, unknown>[];
  error?: string;
}

interface Demo2Stage1State {
  seedSha256: string;
  findingsSha256: string;
  rules: Array<{ id: string; title: string; findingCount: number }>;
  findings: Array<{
    id: string;
    rule: string;
    severity: string;
    evidence: Array<{ role: string; sourceFile: string | null; line: number | null }>;
  }>;
}

interface Demo2Stage2State {
  mappingSha256: string;
  mappingEntries: number;
  derivedGraphSha256: string;
  derivedNodes: number;
  derivedEdges: number;
  discrepancyCounts: Record<string, number>;
  discrepancies: Array<{
    id: string;
    kind: string;
    rule: string | null;
    text: string;
    evidence: Array<{
      organization: string | null;
      role: string;
      sourceFile: string | null;
      line: number | null;
    }>;
  }>;
}

type Demo3Mode = 'offline' | 'live';

interface Demo3CatalogEntry {
  id: string;
  title: string;
  robot: string;
  publisher: { id?: string; name: string };
  license: string;
  retrievedAt: string;
  source?: 'offline' | 'live';
  pointerUrl?: string;
  snapshot: {
    dir: string;
    manifest: string;
    manifestSha256: string;
    baseUrl?: string;
  };
}

interface Demo3VerifyResult {
  ok: boolean;
  stage?: string;
  fileName?: string;
  tampered?: boolean;
  expected?: string;
  actual?: string;
  message?: string;
  snapshotId?: string;
  schemaVersion?: string | null;
  minPrioraVersion?: string | null;
  manifestSha256?: string;
  files?: Record<string, { path: string; bytes: number; rows: number | null; sha256: string }>;
}

interface Demo3QueryRow {
  id: string;
  label: string;
  license: string;
  asserting_source: string;
  unresolved_conflict_ids: string[];
}

interface Demo3StaticArtifact {
  intentPath: string;
  queryResult: Demo3QueryRow[];
}

interface Demo3LiveStats {
  totalNodes: number;
  totalEdges: number;
  conflictsSummary: {
    totalGroups: number;
    unresolvedCount: number;
    resolvedCount: number;
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
  return response.text();
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
  return response.json() as Promise<T>;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

function CliCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(command).then(
        () => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        },
        () => setCopied(false),
      );
    }
  }, [command]);

  return (
    <div className="ods-cli-box">
      <code>{command}</code>
      <button type="button" onClick={handleCopy}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>('demo1');
  const [engineState, setEngineState] = useState<EngineState>({ status: 'loading' });

  // Demo 1 state
  const [demo1Busy, setDemo1Busy] = useState(false);
  const [demo1Result, setDemo1Result] = useState<Demo1Result | null>(null);
  const [demo1Error, setDemo1Error] = useState<string | null>(null);

  // Demo 2 state
  const [demo2Busy, setDemo2Busy] = useState<'idle' | 'stage1' | 'stage2'>('idle');
  const [demo2Stage1, setDemo2Stage1] = useState<Demo2Stage1State | null>(null);
  const [demo2Stage2, setDemo2Stage2] = useState<Demo2Stage2State | null>(null);
  const [demo2Error, setDemo2Error] = useState<string | null>(null);

  // Demo 3 state
  const [demo3Mode, setDemo3Mode] = useState<Demo3Mode>('offline');
  const [demo3Query, setDemo3Query] = useState('SO-101');
  const [demo3SearchedQuery, setDemo3SearchedQuery] = useState('SO-101');
  const [demo3Busy, setDemo3Busy] = useState(false);
  const [demo3Tamper, setDemo3Tamper] = useState(false);
  const [demo3CatalogEntry, setDemo3CatalogEntry] = useState<Demo3CatalogEntry | null>(null);
  const [demo3NotFound, setDemo3NotFound] = useState<string | null>(null);
  const [demo3Verify, setDemo3Verify] = useState<Demo3VerifyResult | null>(null);
  const [demo3Artifact, setDemo3Artifact] = useState<Demo3StaticArtifact | null>(null);
  const [demo3LiveRows, setDemo3LiveRows] = useState<Demo3QueryRow[] | null>(null);
  const [demo3LiveStats, setDemo3LiveStats] = useState<Demo3LiveStats | null>(null);
  const [demo3Error, setDemo3Error] = useState<string | null>(null);

  // Load Ontographia WASM after first paint. Relate WASM stays lazy on click.
  useEffect(() => {
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      loadOntographia().then(
        (engine) => {
          if (!cancelled) setEngineState({ status: 'ready', engine });
        },
        (error: unknown) => {
          if (!cancelled) setEngineState({ status: 'error', detail: errorText(error) });
        },
      );
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, []);

  const loadRelateLazy = useCallback(async () => {
    const mod = await import('../farmbot/relate-loader');
    await mod.initRelateWasm();
    return {
      openRelateDb: mod.openRelateDb,
      executeWire: mod.executeWire,
    };
  }, []);

  const runDemo1 = useCallback(
    async (kind: 'valid' | 'unknown') => {
      if (engineState.status !== 'ready') return;
      setDemo1Busy(true);
      setDemo1Error(null);
      setDemo1Result(null);
      try {
        const intentFile =
          kind === 'valid' ? 'uasl-landing-ports.json' : 'uasl-unknown-term.json';
        const [aspectTtl, intent, sampleGraphBytes, sampleGraphSidecar] = await Promise.all([
          fetchText('./fixtures/demo1/UASL_AspectModel.ttl'),
          fetchJson<Record<string, unknown>>(`./fixtures/demo1/${intentFile}`),
          kind === 'valid'
            ? fetchBytes('./fixtures/demo1/uasl-sample.graph.json')
            : Promise.resolve(undefined),
          kind === 'valid'
            ? fetchText('./fixtures/demo1/uasl-sample.graph.json.sha256')
            : Promise.resolve(undefined),
        ]);
        const relate = kind === 'valid' ? await loadRelateLazy() : null;
        const result = await runDemo1Browser({
          engine: engineState.engine,
          aspectTtl,
          aspectHint: 'UASL_AspectModel.ttl',
          intent,
          sampleGraphBytes,
          sampleGraphSidecar,
          relate: relate ?? undefined,
        });
        setDemo1Result({
          ...(result as Omit<Demo1Result, 'intentLabel'>),
          intentLabel: intentFile,
        });
      } catch (error) {
        setDemo1Result(null);
        setDemo1Error(errorText(error));
      } finally {
        setDemo1Busy(false);
      }
    },
    [engineState, loadRelateLazy],
  );

  const runDemo2Stage1 = useCallback(async () => {
    if (engineState.status !== 'ready') return;
    setDemo2Busy('stage1');
    setDemo2Error(null);
    setDemo2Stage1(null);
    setDemo2Stage2(null);
    try {
      const [catalog, ontology, seedBytes, partSourcesBytes, relate, ...checkJsons] =
        await Promise.all([
          fetchJson<{ datasets: Array<{ id: string; distributions: Record<string, { sha256: string }> }> }>(
            './fixtures/demo2/organizations.json',
          ),
          fetchText('./fixtures/demo2/farmbot.linkml.yaml'),
          fetchBytes('./fixtures/demo2/org-a/farmbot.seed.json'),
          fetchBytes('./fixtures/demo2/org-a/farmbot.part-sources.json'),
          loadRelateLazy(),
          ...INTENT_FILES.map((file) =>
            fetchJson<Record<string, unknown>>(`./fixtures/demo2/checks/${file}`),
          ),
        ]);

      const orgA = catalog.datasets.find((d) => d.id === 'org-a-farmbot');
      if (!orgA) throw new Error('org-a-farmbot entry missing from organizations.json');
      const checks = Object.fromEntries(
        INTENT_FILES.map((file, idx) => [file, checkJsons[idx]]),
      );
      const out = await runDemo2Stage1Browser({
        engine: engineState.engine,
        relate,
        ontology,
        checks,
        seedBytes,
        expectedSeedSha256: orgA.distributions.graph.sha256,
        partSourcesBytes,
        expectedPartSourcesSha256: orgA.distributions.partSources.sha256,
      });
      setDemo2Stage1({
        seedSha256: out.seedSha256,
        findingsSha256: out.findingsSha256,
        rules: out.findings.rules as Demo2Stage1State['rules'],
        findings: out.findings.findings as Demo2Stage1State['findings'],
      });
    } catch (error) {
      setDemo2Stage1(null);
      setDemo2Stage2(null);
      setDemo2Error(errorText(error));
    } finally {
      setDemo2Busy('idle');
    }
  }, [engineState, loadRelateLazy]);

  const runDemo2Stage2 = useCallback(async () => {
    if (engineState.status !== 'ready') return;
    setDemo2Busy('stage2');
    setDemo2Error(null);
    setDemo2Stage1(null);
    setDemo2Stage2(null);
    try {
      const [
        catalog,
        ontology,
        partsIntent,
        orgASeedBytes,
        orgAPartSourcesBytes,
        orgAExportBytes,
        orgBSeedBytes,
        orgBPartSourcesBytes,
        orgBExportBytes,
        mappingBytes,
        relate,
        ...checkJsons
      ] = await Promise.all([
        fetchJson<{
          datasets: Array<{
            id: string;
            organization: { id: string };
            distributions: Record<string, { sha256: string }>;
          }>;
          comparisons: Array<{
            id: string;
            mapping: { path: string; sha256: string };
            derivedGraph: { sha256: string };
          }>;
        }>('./fixtures/demo2/organizations.json'),
        fetchText('./fixtures/demo2/farmbot.linkml.yaml'),
        fetchJson<Record<string, unknown>>('./fixtures/demo2/stage2-parts.json'),
        fetchBytes('./fixtures/demo2/org-a/farmbot.seed.json'),
        fetchBytes('./fixtures/demo2/org-a/farmbot.part-sources.json'),
        fetchBytes('./fixtures/demo2/org-a/farmbot.lplm.json'),
        fetchBytes('./fixtures/demo2/org-b/farmbot.seed.json'),
        fetchBytes('./fixtures/demo2/org-b/farmbot.part-sources.json'),
        fetchBytes('./fixtures/demo2/org-b/farmbot.lplm.json'),
        fetchBytes('./fixtures/demo2/org-a-to-org-b.parts.json'),
        loadRelateLazy(),
        ...INTENT_FILES.map((file) =>
          fetchJson<Record<string, unknown>>(`./fixtures/demo2/checks/${file}`),
        ),
      ]);

      const orgAEntry = catalog.datasets.find((d) => d.id === 'org-a-farmbot');
      const orgBEntry = catalog.datasets.find((d) => d.id === 'org-b-farmbot');
      const comparison = catalog.comparisons.find((c) => c.id === 'org-a-vs-org-b');
      if (!orgAEntry || !orgBEntry || !comparison) {
        throw new Error('Stage 2 comparison entries missing from organizations.json');
      }

      const checks = Object.fromEntries(
        INTENT_FILES.map((file, idx) => [file, checkJsons[idx]]),
      );
      const out = await runDemo2Stage2Browser({
        engine: engineState.engine,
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
      });
      setDemo2Stage2(out as Demo2Stage2State);
    } catch (error) {
      setDemo2Stage1(null);
      setDemo2Stage2(null);
      setDemo2Error(errorText(error));
    } finally {
      setDemo2Busy('idle');
    }
  }, [engineState, loadRelateLazy]);

  const clearDemo3Output = useCallback(() => {
    setDemo3Error(null);
    setDemo3NotFound(null);
    setDemo3CatalogEntry(null);
    setDemo3Verify(null);
    setDemo3Artifact(null);
    setDemo3LiveRows(null);
    setDemo3LiveStats(null);
  }, []);

  const switchDemo3Mode = useCallback(
    (nextMode: Demo3Mode) => {
      setDemo3Mode(nextMode);
      clearDemo3Output();
    },
    [clearDemo3Output],
  );

  const runDemo3 = useCallback(
    async (queryOverride?: string, tamperOverride?: boolean, modeOverride?: Demo3Mode) => {
      const q = queryOverride ?? demo3Query;
      const mode = modeOverride ?? demo3Mode;
      setDemo3SearchedQuery(q);
      const tamper = tamperOverride ?? demo3Tamper;
      setDemo3Busy(true);
      clearDemo3Output();

      try {
        if (mode === 'live') {
          const live = await runDemo3LiveBrowser({
            query: q,
            pointerUrl: DEFAULT_LIVE_POINTER_URL,
            fetchBytes,
            tamperFile: tamper ? 'nodes.parquet' : null,
          });
          if (!live.ok) {
            if (live.entry) setDemo3CatalogEntry(live.entry as Demo3CatalogEntry);
            if (live.stage === 'not-found') {
              setDemo3NotFound(live.reason ?? 'Snapshot not found.');
            } else if (live.verification) {
              setDemo3Verify(live.verification as Demo3VerifyResult);
            } else {
              setDemo3Error(live.message ?? 'Live snapshot retrieval failed.');
            }
            return;
          }
          setDemo3CatalogEntry(live.entry as Demo3CatalogEntry);
          setDemo3Verify(live.verification as Demo3VerifyResult);
          setDemo3LiveRows((live.queryResult ?? []) as Demo3QueryRow[]);
          setDemo3LiveStats((live.stats ?? null) as Demo3LiveStats | null);
          return;
        }

        const catalog = await fetchJson<Record<string, unknown>>(
          './fixtures/demo3/catalog.json',
        );
        const search = searchCatalogBrowser(catalog, q);
        if (!search.ok) {
          setDemo3NotFound(search.reason ?? 'Snapshot not found.');
          return;
        }
        const entry = search.entry as Demo3CatalogEntry;
        setDemo3CatalogEntry(entry);

        const snapBase = `./fixtures/demo3/snapshots/${entry.id}`;
        const manifestBytes = await fetchBytes(`${snapBase}/manifest.json`);
        const verification = (await verifySnapshotBrowser({
          entry,
          manifestBytes,
          fetchFileBytes: (fileName: string) => fetchBytes(`${snapBase}/${fileName}`),
          tamperFile: tamper ? 'nodes.parquet' : null,
        })) as Demo3VerifyResult;
        setDemo3Verify(verification);

        if (verification.ok) {
          const artifact = await fetchJson<Demo3StaticArtifact>(
            './fixtures/demo3/so101-query-result.json',
          );
          setDemo3Artifact(artifact);
        }
      } catch (error) {
        setDemo3Error(errorText(error));
      } finally {
        setDemo3Busy(false);
      }
    },
    [clearDemo3Output, demo3Mode, demo3Query, demo3Tamper],
  );

  return (
    <main>
      <header className="app-header">
        <div>
          <h1>Ontographia &amp; Priora — Deterministic Guardrails Demo</h1>
          <p className="ods-subtitle">
            Independent OSS by EdgeSentry (Ontographia and Priora) designed to work alongside Open
            Data Spaces and Lean PLM concepts, covering SAMM vocabulary guardrails, single- and
            two-organization BOM/BOP checks, and checksum-verified Priora snapshot queries. All
            verification and query computation runs locally in your browser; Demo 3 also supports
            live HTTPS retrieval of static public snapshots from <code>snapshots.edgesentry.io</code>.
          </p>
        </div>
        <nav className="ods-nav" aria-label="Site navigation">
          <a href="../">← Desk-fan (/)</a>
          <a href="../farmbot/">FarmBot Audit (/farmbot/)</a>
        </nav>
      </header>

      {engineState.status === 'error' && (
        <div className="ods-alert ods-alert-error" role="alert">
          Ontographia WASM failed to initialize: {engineState.detail}
        </div>
      )}

      <div className="ods-tabs" role="tablist" aria-label="Ontographia and Priora Demos">
        <button
          id="tab-demo1"
          type="button"
          role="tab"
          className="ods-tab"
          aria-selected={activeTab === 'demo1'}
          aria-controls="panel-demo1"
          onClick={() => setActiveTab('demo1')}
        >
          Demo 1: SAMM Query
        </button>
        <button
          id="tab-demo2"
          type="button"
          role="tab"
          className="ods-tab"
          aria-selected={activeTab === 'demo2'}
          aria-controls="panel-demo2"
          onClick={() => setActiveTab('demo2')}
        >
          Demo 2: BOM/BOP &amp; Two-Org Check
        </button>
        <button
          id="tab-demo3"
          type="button"
          role="tab"
          className="ods-tab"
          aria-selected={activeTab === 'demo3'}
          aria-controls="panel-demo3"
          onClick={() => setActiveTab('demo3')}
        >
          Demo 3: Priora Snapshot
        </button>
      </div>

      {/* DEMO 1 */}
      {activeTab === 'demo1' && (
        <section
          id="panel-demo1"
          role="tabpanel"
          aria-labelledby="tab-demo1"
          className="ods-panel"
        >
          <div className="ods-badge-row">
            <span className="ods-badge">Live in browser: @edgesentry/ontographia-wasm</span>
            <span className="ods-badge">Lazy Relate WASM</span>
          </div>
          <h2>Demo 1 — SAMM Aspect Model Intent Compilation</h2>
          <p>
            Compiles a structured Intent directly against the committed{' '}
            <code>UASL_AspectModel.ttl</code> SAMM fixture using{' '}
            <code>@edgesentry/ontographia-wasm</code>. A valid Intent produces deterministic,
            parameter-bound Cypher 25 and executes on the sample graph; an Intent naming an
            unknown term (<code>landsAt</code>) is rejected before execution.
          </p>

          <div className="ods-actions">
            <button
              type="button"
              className="ods-btn-primary"
              disabled={engineState.status !== 'ready' || demo1Busy}
              onClick={() => runDemo1('valid')}
            >
              {demo1Busy ? 'Running…' : 'Run Valid Intent (uasl-landing-ports.json)'}
            </button>
            <button
              type="button"
              className="ods-btn-danger"
              disabled={engineState.status !== 'ready' || demo1Busy}
              onClick={() => runDemo1('unknown')}
            >
              Run Unknown-Term Intent (uasl-unknown-term.json)
            </button>
          </div>

          {demo1Error && (
            <div className="ods-alert ods-alert-error" role="alert">
              {demo1Error}
            </div>
          )}

          {demo1Result && (
            <div>
              <dl className="ods-meta">
                <div>
                  <dt>Intent Fixture</dt>
                  <dd>{demo1Result.intentLabel}</dd>
                </div>
                <div>
                  <dt>Outcome</dt>
                  <dd>{demo1Result.status === 'ok' ? 'Compiled & Executed' : 'Rejected'}</dd>
                </div>
                <div>
                  <dt>UASL_AspectModel.ttl SHA-256</dt>
                  <dd>
                    <code>{demo1Result.aspectModelSha256}</code>
                  </dd>
                </div>
              </dl>

              {demo1Result.status === 'rejected' ? (
                <div className="ods-alert ods-alert-error" role="alert">
                  <strong>Structured rejection (nothing executed):</strong> {demo1Result.error}
                </div>
              ) : (
                <>
                  <h3>Compiled Cypher 25</h3>
                  <pre>{demo1Result.executedCypher}</pre>
                  <h3>Bound Parameters</h3>
                  <pre>{JSON.stringify(demo1Result.params, null, 2)}</pre>
                  <h3>Answer Rows ({demo1Result.rows?.length ?? 0})</h3>
                  <div className="ods-table-wrap">
                    <table className="ods-table">
                      <thead>
                        <tr>
                          {(demo1Result.columns ?? []).map((col) => (
                            <th key={col}>{col}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {(demo1Result.rows ?? []).map((row, idx) => (
                          <tr key={idx}>
                            {(demo1Result.columns ?? []).map((col) => (
                              <td key={col}>{String(row[col] ?? '')}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          <h3>Local CLI &amp; Optional Stage 2 Discovery Service</h3>
          <CliCommand command='npm run ods:samm-query -- --service "http://www.uasl.com/instance#UaslServiceProd" --intent ods/intents/uasl-landing-ports.json' />
          <p className="ods-muted">
            Optional Stage 2: start the local ODS L4 Discovery Service container stack with{' '}
            <code>docker compose -f ods/docker/compose.yaml up -d --build</code> and pass{' '}
            <code>--discovery-url http://localhost:8085</code> to resolve the same Aspect Model
            through the Discovery Service API.
          </p>
        </section>
      )}

      {/* DEMO 2 */}
      {activeTab === 'demo2' && (
        <section
          id="panel-demo2"
          role="tabpanel"
          aria-labelledby="tab-demo2"
          className="ods-panel"
        >
          <div className="ods-badge-row">
            <span className="ods-badge">Live in browser: Ontographia + Relate WASM</span>
          </div>
          <h2>Demo 2 — BOM/BOP &amp; Two-Organization Discrepancy Checks</h2>
          <p>
            Verifies committed fixture digests via Web Crypto, loads each organization&apos;s
            FarmBot Genesis v1.7 graph into an in-browser <code>:memory:</code> Relate WASM
            database, and runs Ontographia-compiled Cypher checks. Stage 2 compares Organization A
            and Organization B through an explicit part-ID mapping table without guessing by name.
          </p>

          <div className="ods-actions">
            <button
              type="button"
              className="ods-btn-primary"
              disabled={engineState.status !== 'ready' || demo2Busy !== 'idle'}
              onClick={runDemo2Stage1}
            >
              {demo2Busy === 'stage1'
                ? 'Running Stage 1…'
                : 'Run Stage 1 (Single Org: org-a-farmbot)'}
            </button>
            <button
              type="button"
              className="ods-btn-primary"
              disabled={engineState.status !== 'ready' || demo2Busy !== 'idle'}
              onClick={runDemo2Stage2}
            >
              {demo2Busy === 'stage2'
                ? 'Running Stage 2…'
                : 'Run Stage 2 (Two-Org: org-a-vs-org-b)'}
            </button>
          </div>

          {demo2Error && (
            <div className="ods-alert ods-alert-error" role="alert">
              {demo2Error}
            </div>
          )}

          {demo2Stage1 && (
            <div>
              <h3>Stage 1 — Single-Organization BOM/BOP Findings ({demo2Stage1.findings.length})</h3>
              <dl className="ods-meta">
                <div>
                  <dt>Verified org-a Seed SHA-256</dt>
                  <dd>
                    <code>{demo2Stage1.seedSha256}</code>
                  </dd>
                </div>
                <div>
                  <dt>Findings Canonical SHA-256</dt>
                  <dd>
                    <code>{demo2Stage1.findingsSha256}</code>
                  </dd>
                </div>
              </dl>
              <div className="ods-rule-chips">
                {demo2Stage1.rules.map((rule) => (
                  <span key={rule.id} className="ods-rule-chip">
                    <strong>{rule.id}</strong>: {rule.findingCount}
                  </span>
                ))}
              </div>
              <div className="ods-table-wrap">
                <table className="ods-table">
                  <thead>
                    <tr>
                      <th>Finding ID</th>
                      <th>Rule</th>
                      <th>Severity</th>
                      <th>Source Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {demo2Stage1.findings.slice(0, 12).map((f) => (
                      <tr key={f.id}>
                        <td>
                          <code>{f.id}</code>
                        </td>
                        <td>{f.rule}</td>
                        <td>{f.severity}</td>
                        <td>
                          {f.evidence
                            .map((ev) =>
                              ev.line === null
                                ? `${ev.role}: ${ev.sourceFile ?? '—'}`
                                : `${ev.role}: ${ev.sourceFile ?? '—'}:${ev.line}`,
                            )
                            .join(' | ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {demo2Stage1.findings.length > 12 && (
                <p className="ods-muted">
                  Showing 12 of {demo2Stage1.findings.length} findings. Run the local CLI for full
                  output.
                </p>
              )}
            </div>
          )}

          {demo2Stage2 && (
            <div>
              <h3>
                Stage 2 — Two-Organization Cross-BOM/BOP Discrepancies (
                {demo2Stage2.discrepancies.length})
              </h3>
              <dl className="ods-meta">
                <div>
                  <dt>Verified Mapping Entries</dt>
                  <dd>{demo2Stage2.mappingEntries}</dd>
                </div>
                <div>
                  <dt>Derived Graph SHA-256 (Catalog Pin Verified)</dt>
                  <dd>
                    <code>{demo2Stage2.derivedGraphSha256}</code>
                  </dd>
                </div>
                <div>
                  <dt>Discrepancy Counts</dt>
                  <dd>
                    QuantityDifference: {demo2Stage2.discrepancyCounts.QuantityDifference ?? 0},{' '}
                    AbsenceDifference: {demo2Stage2.discrepancyCounts.AbsenceDifference ?? 0},{' '}
                    UnmappedPart: {demo2Stage2.discrepancyCounts.UnmappedPart ?? 0}
                  </dd>
                </div>
              </dl>
              <div className="ods-table-wrap">
                <table className="ods-table">
                  <thead>
                    <tr>
                      <th>Discrepancy ID</th>
                      <th>Kind</th>
                      <th>Detail</th>
                      <th>Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {demo2Stage2.discrepancies.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <code>{item.id}</code>
                        </td>
                        <td>
                          {item.kind}
                          {item.rule ? ` (${item.rule})` : ''}
                        </td>
                        <td>{item.text}</td>
                        <td>
                          {item.evidence
                            .map((ev) => {
                              const loc =
                                ev.line === null
                                  ? (ev.sourceFile ?? '—')
                                  : `${ev.sourceFile ?? '—'}:${ev.line}`;
                              return `${ev.organization ?? 'mapping'} ${ev.role}: ${loc}`;
                            })
                            .join(' | ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <h3>Local CLI Commands</h3>
          <CliCommand command="npm run ods:bom-check -- --dataset org-a-farmbot" />
          <CliCommand command="npm run ods:bom-check:two-org -- --comparison org-a-vs-org-b" />
        </section>
      )}

      {/* DEMO 3 */}
      {activeTab === 'demo3' && (
        <section
          id="panel-demo3"
          role="tabpanel"
          aria-labelledby="tab-demo3"
          className="ods-panel"
        >
          <div className="ods-badge-row">
            {demo3Mode === 'live' ? (
              <>
                <span className="ods-badge">
                  Live in browser: HTTPS pointer &amp; Web Crypto SHA-256
                </span>
                <span className="ods-badge">
                  Local Parquet query: verified in-memory snapshot
                </span>
              </>
            ) : (
              <>
                <span className="ods-badge">
                  Live in browser: Catalog search &amp; Web Crypto SHA-256
                </span>
                <span className="ods-badge ods-badge-static">
                  Query output: Pre-generated by real priora v0.1.8
                </span>
              </>
            )}
          </div>
          <h2>Demo 3 — Priora Public Snapshot Discovery &amp; Verification</h2>
          <p>
            {demo3Mode === 'live' ? (
              <>
                Fetches the live pointer manifest from{' '}
                <code>{DEFAULT_LIVE_POINTER_URL}</code> over HTTPS, retrieves the referenced{' '}
                <code>manifest.json</code> and <code>.parquet</code> snapshot files, verifies every
                SHA-256 checksum with the Web Crypto API (<code>crypto.subtle.digest</code>), and
                queries the verified Parquet tables locally in your browser.
              </>
            ) : (
              <>
                Searches the committed Demo 3 snapshot catalog live in the browser, fetches the
                actual <code>manifest.json</code> and <code>.parquet</code> snapshot files, and
                verifies every SHA-256 checksum with the Web Crypto API (
                <code>crypto.subtle.digest</code>) before displaying the query result.
              </>
            )}
          </p>

          <div
            className="ods-mode-group"
            role="group"
            aria-label="Demo 3 snapshot source mode"
          >
            <button
              type="button"
              className="ods-mode-btn"
              aria-pressed={demo3Mode === 'offline'}
              disabled={demo3Busy}
              onClick={() => switchDemo3Mode('offline')}
            >
              Offline Fixture (CI)
            </button>
            <button
              type="button"
              className="ods-mode-btn"
              aria-pressed={demo3Mode === 'live'}
              disabled={demo3Busy}
              onClick={() => switchDemo3Mode('live')}
            >
              Live Public Snapshot (snapshots.edgesentry.io)
            </button>
          </div>

          <form
            className="ods-search-row"
            onSubmit={(event) => {
              event.preventDefault();
              runDemo3();
            }}
          >
            <label htmlFor="demo3-query">Catalog search:</label>
            <input
              id="demo3-query"
              type="text"
              className="ods-search-input"
              value={demo3Query}
              onChange={(event) => setDemo3Query(event.target.value)}
              placeholder="e.g. SO-101"
            />
            <button type="submit" className="ods-btn-primary" disabled={demo3Busy}>
              {demo3Busy ? 'Verifying…' : 'Search & Verify'}
            </button>
            <button
              type="button"
              disabled={demo3Busy}
              onClick={() => {
                setDemo3Query('SO-101');
                runDemo3('SO-101', demo3Tamper);
              }}
            >
              Preset: SO-101
            </button>
            <button
              type="button"
              disabled={demo3Busy}
              onClick={() => {
                setDemo3Query('unknown-robot');
                runDemo3('unknown-robot', demo3Tamper);
              }}
            >
              Preset: Not-Found Query
            </button>
          </form>

          <div className="ods-actions">
            <button
              type="button"
              className={demo3Tamper ? 'ods-btn-danger-active' : 'ods-btn-danger'}
              disabled={demo3Busy}
              onClick={() => {
                const next = !demo3Tamper;
                setDemo3Tamper(next);
                if (demo3CatalogEntry) {
                  runDemo3(demo3SearchedQuery, next);
                }
              }}
            >
              {demo3Tamper
                ? 'Simulate tamper: ON (flipping byte 0 of nodes.parquet)'
                : 'Simulate tamper (flip 1 byte of nodes.parquet in memory)'}
            </button>
          </div>

          {demo3Error && (
            <div className="ods-alert ods-alert-error" role="alert">
              {demo3Error}
            </div>
          )}

          {demo3NotFound && (
            <div className="ods-alert ods-alert-error" role="alert">
              <strong>Catalog lookup rejected:</strong> {demo3NotFound}
            </div>
          )}

          {demo3CatalogEntry && (
            <div>
              <h3>
                {demo3CatalogEntry.source === 'live'
                  ? 'Catalog Metadata (Live HTTPS Pointer)'
                  : 'Catalog Metadata (Live Search)'}
              </h3>
              <dl className="ods-meta">
                <div>
                  <dt>Snapshot ID</dt>
                  <dd>
                    <code>{demo3CatalogEntry.id}</code>
                  </dd>
                </div>
                <div>
                  <dt>Publisher</dt>
                  <dd>{demo3CatalogEntry.publisher.name}</dd>
                </div>
                <div>
                  <dt>License</dt>
                  <dd>{demo3CatalogEntry.license}</dd>
                </div>
                <div>
                  <dt>Retrieved At</dt>
                  <dd>{demo3CatalogEntry.retrievedAt}</dd>
                </div>
                {demo3CatalogEntry.pointerUrl && (
                  <div>
                    <dt>Pointer Manifest</dt>
                    <dd>
                      <code>{demo3CatalogEntry.pointerUrl}</code>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          )}

          {demo3Verify && !demo3Verify.ok && (
            <div className="ods-alert ods-alert-error" role="alert">
              <strong>
                {demo3Verify.stage === 'manifest-error'
                  ? 'Manifest verification rejected (results withheld):'
                  : 'Web Crypto SHA-256 verification rejected (results withheld):'}
              </strong>{' '}
              {demo3Verify.message}
              {demo3Verify.expected && demo3Verify.actual && (
                <dl className="ods-meta">
                  <div>
                    <dt>File</dt>
                    <dd>{demo3Verify.fileName}</dd>
                  </div>
                  <div>
                    <dt>Expected SHA-256 (manifest.json)</dt>
                    <dd>
                      <code>{demo3Verify.expected}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Actual SHA-256 (Web Crypto)</dt>
                    <dd>
                      <code>{demo3Verify.actual}</code>
                    </dd>
                  </div>
                </dl>
              )}
            </div>
          )}

          {demo3Verify && demo3Verify.ok && (
            <div>
              <div className="ods-alert ods-alert-ok">
                <strong>Web Crypto SHA-256 verification passed:</strong> <code>manifest.json</code>{' '}
                and all {Object.keys(demo3Verify.files ?? {}).length} Parquet files matched their
                recorded digests.
              </div>
              <div className="ods-table-wrap">
                <table className="ods-table">
                  <thead>
                    <tr>
                      <th>Snapshot File</th>
                      <th>Bytes</th>
                      <th>Rows</th>
                      <th>Verified SHA-256 (Web Crypto)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.values(demo3Verify.files ?? {}).map((file) => (
                      <tr key={file.path}>
                        <td>
                          <code>{file.path}</code>
                        </td>
                        <td>{file.bytes}</td>
                        <td>{file.rows ?? '—'}</td>
                        <td>
                          <code>{file.sha256}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {demo3Verify?.ok && demo3LiveRows && (
            <div>
              <div className="ods-alert ods-alert-ok">
                <strong>Live local Parquet query (verified in-memory snapshot):</strong> Queried{' '}
                {demo3LiveRows.length} dataset link{demo3LiveRows.length === 1 ? '' : 's'} for{' '}
                <code>{demo3CatalogEntry?.robot ?? 'SO-101'}</code> locally from verified Parquet
                buffers
                {demo3LiveStats
                  ? ` (${demo3LiveStats.totalNodes} nodes, ${demo3LiveStats.totalEdges} edges, ${demo3LiveStats.conflictsSummary.unresolvedCount} unresolved / ${demo3LiveStats.conflictsSummary.resolvedCount} resolved conflicts)`
                  : ''}
                .
              </div>
              <div className="ods-table-wrap">
                <table className="ods-table">
                  <thead>
                    <tr>
                      <th>Dataset ID</th>
                      <th>License (SPDX)</th>
                      <th>Asserting Source</th>
                      <th>Unresolved Conflicts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {demo3LiveRows.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <code>{row.id}</code>
                        </td>
                        <td>{row.license}</td>
                        <td>
                          <code>{row.asserting_source}</code>
                        </td>
                        <td>
                          {row.unresolved_conflict_ids.length > 0
                            ? row.unresolved_conflict_ids.join(', ')
                            : 'none'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {demo3Verify?.ok && demo3Artifact && (
            <div>
              <div className="ods-alert ods-alert-note">
                <strong>Pre-generated query output (real priora v0.1.8):</strong> This result was
                generated at build/commit time by real <code>priora v0.1.8</code> over{' '}
                <code>{demo3Artifact.intentPath}</code> and drift-checked in CI. Live arbitrary
                Intent execution runs via the local CLI below.
              </div>
              <div className="ods-table-wrap">
                <table className="ods-table">
                  <thead>
                    <tr>
                      <th>Dataset ID</th>
                      <th>License (SPDX)</th>
                      <th>Asserting Source</th>
                      <th>Unresolved Conflicts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {demo3Artifact.queryResult.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <code>{row.id}</code>
                        </td>
                        <td>{row.license}</td>
                        <td>
                          <code>{row.asserting_source}</code>
                        </td>
                        <td>
                          {row.unresolved_conflict_ids.length > 0
                            ? row.unresolved_conflict_ids.join(', ')
                            : 'none'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <h3>Local CLI (Live Arbitrary Intent Execution)</h3>
          <CliCommand command="npm run ods:priora-query -- --query SO-101 --json" />
        </section>
      )}
    </main>
  );
}
