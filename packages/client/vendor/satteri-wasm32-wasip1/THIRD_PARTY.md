# Sätteri WASI browser binding

This directory is the unmodified package payload from
`@bruits/satteri-wasm32-wasip1@0.12.0`, except that its `package.json` is marked
private and its generated browser loader starts its memory at 985 pages instead
of 4000. `oxlint.config.ts` ignores the directory: the code is not ours to edit.

Upstream's `initial: 4000` commits 250 MB in every tab as soon as the first
message renders. 985 pages (61.6 MB) is the minimum the binary's memory import
declares; the memory grows on demand up to the unchanged `maximum`. Reapply the
change in `satteri_napi.wasip1-browser.js` when updating the package, after
checking the new binary's minimum (an `initial` below it fails to instantiate).

Until 0.11.7 the package (then `@bruits/satteri-wasm32-wasi`) also carried
`cpu: ["wasm32"]`, which Bun does not accept as an install architecture. 0.12.0
has no such restriction, so the memory change is what still needs this copy.

- Source: https://github.com/bruits/satteri
- License: MIT (as declared by the package)
- npm integrity: `sha512-lz3T6YIW5++mceZ1gQEDPNM2UNnM3DuTc9jKlFYZQIWkzPY32SRdhZP+p2cPaPiSHi9V2kMRtteLAdc3K6APUw==`
- WASM artifact: `satteri_napi.wasm32-wasip1.wasm`
