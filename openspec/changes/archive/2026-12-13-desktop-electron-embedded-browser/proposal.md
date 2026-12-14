# Proposal

## Why

In the desktop app, the browser the agent drives is a headless Chromium on the runner whose frames are streamed into the Browser Panel: input lags, text is a JPEG, and the user cannot use the page as a real browser. Antigravity shows that an Electron app can place a real Chromium tab (`WebContentsView`) inside its window and let the agent drive that same tab over CDP. Our desktop app is Tauri, whose system webview has no CDP on Linux or macOS, so it cannot do this. The Phase 0 spike (`spikes/electron-embedded-browser/README.md`, 23/23 checks) showed that the runner's Playwright code can drive Electron tabs through a CDP relay over `webContents.debugger` without exposing funny's own window.

## What Changes

- **BREAKING (desktop distribution):** the desktop app moves from Tauri (`src-tauri/`) to Electron (`packages/desktop`). Installers change format and identity. The Tauri app, its Rust code (`pty.rs`, `fonts.rs`, preview and annotator windows), `@tauri-apps/*` and the Tauri CI workflow are removed.
- The desktop app starts the funny server (the same Bun-compiled binary), and by default a local runner. It loads the client from the server's origin, so the browser transport (same origin) applies. It can also point at a remote funny server instead of starting one.
- Desktop terminals use the runner's PTY, as the web client does. The font picker uses Chromium's `queryLocalFonts()`. The Tauri-only terminal and font code goes away.
- **New: embedded browser.** In the desktop app, a browser session can run in native Chromium tabs inside the app's window instead of a headless Chromium on the runner. The runner reaches those tabs only through a token-protected loopback CDP relay in the app's main process. The relay exposes browser tabs and never funny's own window.
- The agent's browser tools (`funny_browser`) stay the same. The runner picks the browser host per session: the embedded host when the desktop app's relay is available to it, the headless Chromium otherwise.
- The Browser Panel presents a session natively when the viewer is the desktop app that hosts it. Any other viewer (the web client, another desktop app, a steer sharee, or a remote or sandbox runner) keeps the streamed presentation, which works on embedded tabs too.
- The dev-server preview window and the external annotator window become embedded browser tabs.

## Capabilities

### New Capabilities

- `desktop-app`: the Electron desktop shell. It covers starting and stopping the server and the local runner, choosing a local or remote server, loading the client, the preload API the client may use, host permissions, and packaging per platform.
- `embedded-browser`: browser sessions hosted in native tabs of the desktop app. It covers the CDP relay and its isolation rules, host selection and fallback, native versus streamed presentation, background tabs, profiles, user agent, and overlays drawn above native tabs.

### Modified Capabilities

- `client-platform-services`: the "Web and Tauri compatibility" requirement becomes "Web and desktop compatibility". The desktop app uses the same-origin browser transport, and the Tauri localhost transport goes away.

## Impact

- **Removed:** `src-tauri/`, `scripts/build-sidecar.ts` (Tauri triple naming), `@tauri-apps/api`, `@tauri-apps/cli`, `.github/workflows/build.yml` (Tauri action), the `tauri*` scripts, and the `tauri://` / `https://tauri.localhost` CORS origins in `packages/runtime/src/app/setup-middleware.ts`.
- **New:** `packages/desktop` (Electron main, preload, CDP relay, `electron-builder` config) and a new desktop build workflow.
- **Client:** `HostMode 'tauri'` (`packages/client-core/src/platform.ts`, `endpoint-policy.ts`) is replaced by a desktop detection through the preload API. The `__TAURI_INTERNALS__` checks go away (terminal, fonts, preview, annotator, shortcuts, tool rail). The Browser Panel gets a native presentation, and the `check-layering.ts` rule changes accordingly.
- **Runtime:** `browser-session/host-pool.ts` and `browser-automation/browser-host.ts` gain an embedded host behind the same interface. Browser-session events carry the host kind and the hosting desktop instance.
- **Server:** the sidecar entry keeps working. The server must serve the client bundle in the compiled binary.
- **Dependencies:** `electron`, `electron-builder` and `ws` in `packages/desktop`. Installers become larger: Chromium is bundled, about 100 MB more than Tauri.
- **Docs:** `CLAUDE.md`, `openwiki/architecture/client-platform-boundary.md`, `openwiki/architecture/overview.md`, `openwiki/operations/deployment-and-auth.md`, `INSTALL.md`.
