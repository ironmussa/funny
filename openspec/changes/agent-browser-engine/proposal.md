# Proposal

## Why

Funny's browser stack (Playwright over our own headless Chromium, plus the Electron app's tabs behind a CDP relay) gives the agent a page to act on but little feedback about what its actions did: no console, no page errors, no network log, no before/after diff. Vercel's `agent-browser` (Apache-2.0) ships those as commands, manages its own Chrome per session, and streams the viewport with input over a WebSocket. Maintaining two browser hosts (headless and embedded), a CDP relay, and the code that keeps them equivalent costs more than adopting one engine that already does this. The member asked to replace the whole stack rather than attach `agent-browser` to our browser.

## What Changes

- **BREAKING**: the runner drives every browser session through `agent-browser`. One `agent-browser` session per funny browser session, launched and owned by the runner; Playwright is no longer the engine (`BrowserHost`, `EmbeddedBrowserHost`, `BrowserHostPool`, `ChromeSession` screencast and input are removed).
- **BREAKING**: the desktop app no longer hosts browser tabs. The `WebContentsView` tabs, the loopback CDP relay and its descriptor (`desktop-relay.json`, `FUNNY_DESKTOP_RELAY`) are removed; the desktop app shows the Browser Panel streamed, like the web client. The agent's cursor and action overlay is then visible in every client.
- The panel's frames and the user's input come from the `agent-browser` stream server (frames with page metadata, URL and status messages, mouse, keyboard and touch input), relayed by the runner to the server over the existing `browser.v1` browser-session messages. The browser never reaches the client directly.
- The agent keeps funny's `browser_*` MCP tools (thread binding, ownership, permission mode, shared control are unchanged) and gains feedback tools backed by `agent-browser`: console messages, page errors, network requests, a snapshot or screenshot diff, element highlight, and web vitals. Agents do not get the `agent-browser` CLI or its MCP server directly.
- Per-user persistent profiles move to `agent-browser --profile <dir>` under the user's runner directory; ephemeral sessions run without a profile. Downloads go to the user's downloads folder through `--download-path`.
- `agent-browser` is pinned and installed by the runner (its Chrome for Testing included); the `--allowed-domains`, `--action-policy` and `--content-boundaries` controls are applied by the runner where they fit funny's permission model.

## Capabilities

### New Capabilities

- `browser-feedback-tools`: the agent's tools that report what the page did after its actions: console messages, page errors, network requests, diff between two snapshots or screenshots, element highlight and web vitals, bound to the thread's session like the other browser tools.

### Modified Capabilities

- `agent-browser-automation`: the session's engine becomes `agent-browser`; sessions, profiles, idle close and recording are defined against it; the agent never reaches `agent-browser` directly.
- `embedded-browser`: removed. The desktop app no longer hosts browser tabs or a CDP relay; it shows the streamed panel.
- `browser-downloads`: downloads are saved by `agent-browser` into the user's folder; the capture and reporting of each download is rebuilt on what `agent-browser` exposes.

## Impact

- **Runtime**: `services/browser-automation/*`, `services/browser-session/*`, `services/browser-session-manager.ts`, `browser-tools.ts` rewritten on an `agent-browser` adapter (daemon per session, CLI calls with `--json`, the stream WebSocket); `@funny/core/chrome` (`ChromeSession`) no longer used by the browser; the headless-Chromium downgrade guard (`profile-version.ts`) and the host pool fix go away with the hosts.
- **Desktop**: `src/embedded-browser/*`, `src/relay/*`, the relay descriptor in `settings.ts` and its wiring in `main.ts` removed.
- **Client**: `NativeBrowserViewport`, the native/streamed switch in `BrowserUrlBar`, `useNativeEmbeddedTarget` removed; the streamed viewport and `AgentActionEffects` stay.
- **Shared / server**: `browser.v1` browser-session messages keep their shape; the `sessionHost: 'embedded'` value and `desktopInstanceId` fields become unused.
- **Dependencies**: adds `agent-browser` (Rust CLI plus its Chrome for Testing download) to the runner's install, Railway image and sandbox templates; removes Playwright's Chromium download from the runner path (Playwright stays for e2e tests).
- **Existing profiles**: the headless profile (`profileDirFor`) and the desktop app's embedded profiles are not readable by `agent-browser`'s Chrome version for sure; members may need to sign in again.
