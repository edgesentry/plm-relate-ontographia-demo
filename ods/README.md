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
npm run ods:demo -- \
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
npm run ods:demo -- --service "http://www.example.com/unresolved-instance#UnresolvableServiceProd" \
  --intent ods/intents/uasl-landing-ports.json          # exits 2
npm run ods:demo -- --service "http://www.uasl.com/instance#UaslServiceProd" \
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
npm run ods:demo -- --discovery-url http://localhost:8085 \
  --service "http://www.uasl.com/instance#UaslServiceProd" \
  --intent ods/intents/uasl-landing-ports.json          # same rows as Stage 1
docker compose -f ods/docker/compose.yaml down -v
```

Exit codes are the same; an unreachable Discovery Service, an HTTP error or a
digest mismatch exits `1`. `ODS_DISCOVERY_PORT` and `ODS_FIXTURES_PORT`
change the host ports (8085, 8086). The database password in the compose file
is the upstream sample value for a local demo only.

## Tests

```bash
npm run test:ods
```

The suite runs offline on the committed fixtures: catalog resolution (both
pinned services, the deliberately unresolvable entry, unknown ids, ambiguous
declarations), Aspect Model loading through the vendored engine (class lists
for both models, the no-Aspect/Entity error, the digest check), the valid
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
  pipeline; `ods/lib/engine.mjs` — engine loading with digest verification;
  `ods/lib/turtle.mjs` — the minimal Turtle reader these fixtures need.
- `ods/intents/` — the preset Intent JSON files.
- `ods/graph/` — the synthetic sample graph and its SHA-256 sidecar,
  regenerated by `node ods/scripts/build-sample-graph.mjs`.
- `ods/scripts/ods-demo.mjs` — the CLI.
- `ods/fixtures/sdk-for-semantics/` — public ODS fixtures, byte-for-byte;
  see `ods/fixtures/sdk-for-semantics/PROVENANCE.md` (upstream repository,
  commit, per-file digests, MIT license).
- `ods/vendor/ontographia-wasm/` — the pinned SAMM-capable Ontographia WASM
  build used until a released `@edgesentry/ontographia-wasm` includes the
  SAMM adapter; see `ods/vendor/ontographia-wasm/PROVENANCE.md` (source
  commit, toolchain, digest, Apache-2.0). `ods/lib/engine.mjs` verifies the
  digest before every use.
- `ods/fixtures/test/` — small fixtures written for this repository (the
  deliberately unresolvable service and a SAMM file with no Aspect/Entity).

The existing FarmBot pages, tests, and the single-seed loading path are
unchanged by this demo.
