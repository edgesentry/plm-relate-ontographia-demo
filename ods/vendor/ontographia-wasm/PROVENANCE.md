# Vendored `ontographia_wasm.wasm` — provenance

This directory carries a pinned WebAssembly build of Ontographia used by the
ODS demo because the published `@edgesentry/ontographia-wasm` release in
`package.json` does not yet include the SAMM Aspect Model adapter
(edgesentry/ontographia#200/#201). The bytes are loaded through the published
package's JavaScript loader (`loadOntographia(bytes)`, which accepts module
bytes), so no fork of the loader is kept here.

- **Source repository:** https://github.com/edgesentry/ontographia (branch
  `main`, commit `f1f799a`, which contains the SAMM adapter).
- **Build command:** `bash bindings/wasm/scripts/build-package.sh` (the same
  script the repository's release workflow runs; output taken from
  `bindings/wasm/pkg`).
- **Toolchain:** Rust 1.94.0, target `wasm32-unknown-unknown`.
- **ABI version:** 1 (asserted by the loader at instantiation).
- **License:** Apache-2.0 (same as the published package).
- **sha256:** `720fc4acb023cb59fba97e2450ba6ae07d3902cc18c72c42a049d564288202d9`

`ods/lib/engine.mjs` verifies this digest before instantiating the module and
fails if the vendored bytes differ.

**Replacement plan:** this file is deleted and the demo switches back to
`node_modules/@edgesentry/ontographia-wasm/ontographia_wasm.wasm` as soon as a
released `@edgesentry/ontographia-wasm` version includes the SAMM adapter; the
loader call is the only place that names the vendored path.
