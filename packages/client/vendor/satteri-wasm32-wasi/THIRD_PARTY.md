# Sätteri WASI browser binding

This directory is the unmodified package payload from
`@bruits/satteri-wasm32-wasi@0.11.7`, except that its `cpu: ["wasm32"]`
restriction has been removed from `package.json`, its generated browser
loader has a lint directive for its upstream underscored internals, and that
loader starts its shared memory at 985 pages instead of 4000.

Upstream's `initial: 4000` commits 250 MB in every tab as soon as the first
message renders. 985 pages (61.6 MB) is the minimum the binary's memory import
declares; the memory grows on demand up to the unchanged `maximum`. Reapply the
change in `satteri_napi.wasi-browser.js` when updating the package, after
checking the new binary's minimum (an `initial` below it fails to instantiate).

Bun does not accept `wasm32` as an install architecture and otherwise skips the
package, even when it is a direct dependency. The binding is a browser asset,
not host-native code, so the restriction is inapplicable when Vite bundles it.

- Source: https://github.com/bruits/satteri
- License: MIT (as declared by the package)
- npm integrity: `sha512-L46f6rtlaBR4fsTWGCTFcXtbtka2GyM3l9TsmE0FgTxjXGq+sndYg5X3hzlhWDkNvJpRtCHCmgTRJ5+cIi4o3A==`
- WASM artifact: `satteri_napi.wasm32-wasi.wasm`
