# ODS Demo 1 — Stage 1 (offline) and Stage 2 (local Discovery Service)

This directory is Demo 1 of the ODS sequence for Issue #149: answering a
question about a published ODS service with deterministic, validated,
parameter-bound Cypher, where the vocabulary comes from an ODS SAMM Aspect
Model instead of a hand-written ontology file.

Stage 1 runs fully offline on recorded fixtures: a static catalog of
services, the public ODS `SDK-for-semantics` Turtle files, a synthetic sample
graph, and the pinned Ontographia engine. No ODS L2/L3 service, Discovery
Service, Keycloak, or network access is involved. Stage 2 (below) finds the
same service through a locally running ODS L4 Discovery Service in containers
and returns the same answer rows and executed Cypher.

## One command

```bash
npm run ods:samm-query -- \
  --service "http://www.uasl.com/instance#UaslServiceProd" \
  --intent ods/intents/uasl-landing-ports.json
```

The run prints, in one pass: the answer rows, the executed Cypher with its
parameters, the source Aspect Model file with its SHA-256 digest, and the
sample graph digest. Add `--json` for the same result as a JSON object.

The pipeline behind the command (`ods/lib/run.mjs`, `runDemo(...)`):

1. **Catalog resolve** — `ods/catalog/static-catalog.json` is the recorded
   static list. `ods/lib/catalog.mjs` reads the service's instance `.ttl`,
   takes its `dcterms:conformsTo` values, keeps the `urn:samm:` ones, and
   resolves to the pinned `*_AspectModel.ttl` that declares exactly one of
   them `a samm:Aspect`. Zero or several candidates are reported as
   unresolved — never guessed by file-name similarity. The `*_API.ttl` and
   `*_Instance.ttl` files are connection metadata only and are never loaded
   as ontologies.
2. **Aspect Model load** — `ods/lib/aspect.mjs` loads the model through the
   Ontographia SAMM adapter, records the file's SHA-256, and proves the
   adapter understood it by probing every `samm:Aspect`/`samm:Entity` it
   declares. A file that yields no loadable class is an error ("loaded as an
   empty ontology"), never a successful load.
3. **Intent compile** — the Intent JSON is validated against the loaded
   vocabulary and compiled to parameter-bound Cypher 25. An Intent naming a
   class, property, or relationship the model does not declare is rejected
   before execution, with the unknown term in the error.
4. **Execute** — the compiled Cypher runs in the Relate WASM engine against
   the pinned sample graph for that aspect.

Exit codes: `0` answered, `2` unresolved service, `3` rejected Intent, `1`
operational error (bad arguments, digest mismatch, missing file).

Try the failure paths:

```bash
npm run ods:samm-query -- --service "http://www.example.com/unresolved-instance#UnresolvableServiceProd" \
  --intent ods/intents/uasl-landing-ports.json          # exits 2
npm run ods:samm-query -- --service "http://www.uasl.com/instance#UaslServiceProd" \
  --intent ods/intents/uasl-unknown-term.json            # exits 3, names 'landsAt'
```

## Stage 2: discovery through a local ODS L4 Discovery Service

Stage 2 replaces step 1 only. With `--discovery-url`, the CLI asks the
Discovery Service for the service (JSON-RPC `findDomainApplication` on
`POST /api/v1/uasl/operations`), reads the registration's JSON-LD
(`domainAppRdf`), retrieves the instance file (`rdfs:isDefinedBy`) and the
API file (`dcat:endpointDescription`), takes the `urn:samm:` values of the
service's `dcterms:conformsTo`, and downloads the single registered
`dcat:distribution` whose `dcterms:conformsTo` is that URN. Every download
must be http(s) and match its registered sha256; the Aspect Model must declare
the URN `a samm:Aspect`. Anything that does not match exactly is reported as
unresolved. Steps 2–4 are unchanged, so the rows, executed Cypher and model
digest equal Stage 1; only the reported model source is the URL.

`ods/docker/compose.yaml` runs, on Mac or Linux with Docker:
`open-dataspaces/L4-discovery-service` (`discovery-service/uasl`, built from
commit `69c8600f5089d7b4ce6d83489d538acea8d0c92e`) with its MySQL database, a
read-only server for `ods/fixtures/*.ttl` (`ods/docker/serve-fixtures.mjs`),
and a one-shot `seed` job (`ods/docker/seed.mjs`) that registers every
static-catalog service. Ports bind to `127.0.0.1` only.

```bash
docker compose -f ods/docker/compose.yaml up -d --build
docker compose -f ods/docker/compose.yaml logs seed     # "seeded 3 services ..."
npm run ods:samm-query -- --discovery-url http://localhost:8085 \
  --service "http://www.uasl.com/instance#UaslServiceProd" \
  --intent ods/intents/uasl-landing-ports.json          # same rows as Stage 1
docker compose -f ods/docker/compose.yaml down -v
```

Exit codes are the same; an unreachable Discovery Service, an HTTP error or a
digest mismatch exits `1`. `ODS_DISCOVERY_PORT` and `ODS_FIXTURES_PORT`
change the host ports (8085, 8086). The database password in the compose file
is the upstream sample value for a local demo only.

## Demo 2 Stage 1: one organization's BOM/BOP documents (Issue #150)

Demo 2 extends the discover -> retrieve -> query pattern to datasets that
organizations publish. Stage 1 covers one organization. The data is simulated
from the public FarmBot Genesis v1.7 documents; it is not shipbuilding data.

```bash
npm run ods:bom-check -- --dataset org-a-farmbot          # add --json for JSON
npm run ods:bom-check -- --dataset org-a-farmbot --verify-upstream-schema   # needs network
npm run ods:bom-check -- --dataset org-unpublished        # exits 2 (unresolved)
```

The run (`ods/demo2/lib/run.mjs`):

1. **Find** the dataset in the recorded organization catalog
   (`ods/demo2/catalog/organizations.json`, no TTL needed). An unknown id or a
   listed file that does not exist is reported as unresolved (exit `2`).
2. **Retrieve** the graph (`farmbot/dist/farmbot.seed.json`), the part page
   paths (`farmbot.part-sources.json`) and the Lean PLM style export
   (`ods/demo2/datasets/org-a/farmbot.lplm.json`); each must match the
   SHA-256 the catalog records (exit `1` otherwise).
3. **Validate** the export offline with the demo's own JSON Schema
   (`ods/demo2/schema/exchange.schema.json`): the envelope, each entity
   payload and the evidence sidecar (evidence URI, source file and line,
   change history), plus references and evidence coverage. The export must
   name the same graph and part-source digests. The upstream Lean PLM draft
   schema is not stored in this repository. `--verify-upstream-schema` fetches
   it at run time from the pinned commit, checks its SHA-256 against
   `ods/demo2/upstream/lplm-pin.json` and validates every entity against it;
   a failed fetch, a digest mismatch or a violation exits `1`
   (`ods/demo2/upstream/PROVENANCE.md`).
4. **Check** the graph with the existing FarmBot document mismatch rules
   (R1-R9). Every finding keeps its evidence file and line and the executed
   Cypher. The output is identical to `farmbot/dist/farmbot.findings.json`
   for the same data. The tool lists where documents disagree; it does not
   decide which document is correct.

Export mapping: parts become `ProductionItem`s grouped by BOM category;
`AssemblyChapter` (constructed EBOM grouping) and `PreAssembly` / `Kit` /
`Bag` / `Carton` (constructed MBOM groupings) become `ProductionItem`s;
usage lines that resolve to an item become `ItemConfiguration`s with their
quantity when stated. Assembly chapters and pre-assemblies are document
structure, not factory routings, so they appear as `ProductionProcess`
containers and no `ProductionStep` or step order is exported. Regenerate the
export and catalog digests with `node ods/demo2/scripts/export-lplm.mjs`.

## Demo 2 Stage 2: two organizations and an explicit part-ID mapping (Issue #155)

Stage 2 compares two organizations' BOM/BOP documents. Organization B
(`ods/demo2/datasets/org-b/`) is simulated: it is derived deterministically
from organization A's FarmBot Genesis v1.7 graph with the differences listed in
`ods/demo2/lib/org-b.mjs` (changed part quantities, two parts under other ids
and names, removed assembly-chapter usage lines, and one part left out of the
mapping). It is not shipbuilding data.

```bash
npm run ods:bom-check:two-org -- --comparison org-a-vs-org-b          # add --json (and --full) for JSON
```

Exit codes: `0` ok; `1` digest mismatch on any input or on the derived graph,
invalid export or bad arguments; `2` unresolved catalog entry, file or mapped
part; `3` malformed, conflicting, duplicated or ambiguous mapping table.

The run (`ods/demo2/lib/stage2.mjs`) resolves the comparison entry in the
catalog, retrieves and validates both organizations like Stage 1, checks the
mapping table (`ods/demo2/mappings/org-a-to-org-b.parts.json`, AS-IS ->
standard -> TO-BE, one entry per line) against its pinned SHA-256, runs the
FarmBot checks and one parts query on each organization's own graph, and builds
a derived graph (`ods/demo2/lib/cross-org.mjs`). The derived graph is an
application-layer artifact, separate from the Ontographia ontology and the
Cypher 25 checks: part ids are copied under organization namespaces
(`org-a::part:...`), joins come only from mapping entries, and comparison
nodes (`QuantityDifference`, `AbsenceDifference`, `UnmappedPart`) are new
nodes. Its SHA-256 must match the catalog pin. Absence rules R3, R4, R7 and R8
run per organization and are compared through the mapping; R6 name-based
inference and the other rules stay per organization. Every discrepancy keeps
the mapping-entry line, the evidence file and line and the executed Cypher of
both organizations. Regenerate the data and pins with
`node ods/demo2/scripts/build-stage2-data.mjs` (`--check` to verify).

## Demo 3 Stage 1: priora public snapshot (Issue #151)

Demo 3 applies the discover -> retrieve -> query pattern to a public `priora`
snapshot fixture (`ods/demo3/fixtures/`):

```bash
npm run ods:priora-query -- --query SO-101 --json
npm run ods:priora-query -- --query unknown-robot   # exits 2 (not found)
```

## Static Web showcase (`/ods/`)

`ods/index.html` builds to `dist/ods/index.html` and serves Demos 1–3 on Cloudflare Workers Assets with zero Worker changes:
- Demo 1 and Demo 2 run `@edgesentry/ontographia-wasm` and lazy `@relate/relate-wasm` in the browser over the committed fixtures.
- Demo 3 runs live catalog search and Web Crypto SHA-256 verification (with an in-memory tamper toggle) over the fetched `manifest.json` and `.parquet` files, and displays the committed `priora v0.1.8` query artifact (`ods/demo3/fixtures/so101-query-result.json`), which CI drift-checks against `ods:priora-query`.

1. **Search** `ods/demo3/fixtures/catalog.json` for a matching snapshot entry
   (recording `publisher`, `license`, `retrievedAt`, and `manifestSha256`).
   Zero or ambiguous matches exit `2` without guessing.
2. **Verify** `manifest.json` and every Parquet table's SHA-256 digest before
   querying (any mismatch exits `1`).
3. **Query** the verified snapshot with `priora query` (`PRIORA_BIN` or
   `priora` on `PATH`) and return the catalog metadata, verification digests,
   and unchanged `priora query` JSON rows (`asserting_source`,
   `unresolved_conflict_ids`, and SPDX-normalized `license`).

## Tests

```bash
npm run test:ods
```

The suite runs offline on the committed fixtures: catalog resolution (both
pinned services, the deliberately unresolvable entry, unknown ids, ambiguous
declarations), Aspect Model loading through the published `@edgesentry/ontographia-wasm`
engine (class lists for both models, the no-Aspect/Entity error), the valid
and rejected Intents end to end, the CLI exit codes, and the sample-graph
sidecar and deterministic rebuild. Stage 2 tests (`ods/test/discovery.test.mjs`)
seed a local mock of the Discovery Service HTTP contract
(`ods/test/mock-discovery.mjs`) with the real seed script and require the
Stage 1 rows, Cypher and digests, plus the unresolved, rejected, unreachable,
HTTP-error, digest-mismatch and compose-file cases.

## Layout

- `ods/catalog/static-catalog.json` — the recorded static catalog.
- `ods/lib/catalog.mjs` — service resolution; `ods/lib/aspect.mjs` — Aspect
  Model loading with the empty-ontology guard; `ods/lib/run.mjs` — the shared
  pipeline; `ods/lib/engine.mjs` — engine loading from `node_modules`;
  `ods/lib/turtle.mjs` — the minimal Turtle reader these fixtures need.
- `ods/intents/` — the preset Intent JSON files.
- `ods/graph/` — the synthetic sample graph and its SHA-256 sidecar,
  regenerated by `node ods/scripts/build-sample-graph.mjs`.
- `ods/scripts/ods-demo.mjs` — the CLI.
- `ods/fixtures/sdk-for-semantics/` — public ODS fixtures, byte-for-byte;
  see `ods/fixtures/sdk-for-semantics/PROVENANCE.md` (upstream repository,
  commit, per-file digests, MIT license).
- `ods/fixtures/test/` — small fixtures written for this repository (the
  deliberately unresolvable service and a SAMM file with no Aspect/Entity).

The existing FarmBot pages, tests, and the single-seed loading path are
unchanged by this demo.
