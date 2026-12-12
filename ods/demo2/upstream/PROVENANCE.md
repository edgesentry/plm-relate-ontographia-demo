# Provenance

The Lean PLM draft schema is **not vendored** in this repository. No file or
text from it is committed here, including in tests.

Upstream: <https://github.com/ivi-lplm/doc>, file `lplm-schema.json`.

`lplm-pin.json` pins the commit and the SHA-256 of that file. With
`--verify-upstream-schema` the CLI fetches the file at run time from the raw
GitHub URL of the pinned commit, compares the SHA-256 of the downloaded bytes
with the pin, and validates every exported entity against the fetched
`$defs`. A network error, a non-200 status, a digest mismatch or a validation
error stops the run with exit 1. Without the flag the run is offline and uses
only the demo's own schema (`../schema/exchange.schema.json`), which was
written for this demo and is not derived from the upstream file.

The upstream repository has no license file at the pinned commit, which is why
nothing from it is redistributed here.
