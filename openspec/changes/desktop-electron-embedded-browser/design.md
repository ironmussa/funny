# Design

## Context

- The desktop app today is Tauri 2 (`src-tauri/`, about 450 lines of Rust). It starts the server as a sidecar, which is `scripts/sidecar-entry.ts` compiled with `bun build --compile`; it never starts a runner. It also has a local PTY (`pty.rs`), a font lister (`fonts.rs`), a dev-server preview window (`__PREVIEW_MODE__`) and an external annotator window that injects `injected/annotator.js`. The client loads from `packages/client/dist` and talks to `http://localhost:3001` (`HostMode 'tauri'`).
- The agent's browser runs on the runner. `browser-session/host-pool.ts` keeps one `BrowserHost` per user, a headless Chromium driven with Playwright `connectOverCDP` (`browser-automation/browser-host.ts`). The panel streams the tab with `ChromeSession` (`@funny/core/chrome`, `chrome-remote-interface`, `Page.startScreencast`) and sends input back through `browser-session:*` messages.
- The Phase 0 spike (`spikes/electron-embedded-browser/`) proved the core mechanism: Playwright 1.61 drives Electron 45 `WebContentsView` tabs through a relay over `webContents.debugger` (23/23 checks), and funny's window stays out of reach. Its README lists the protocol details the relay must get right and the background-rendering finding.

See proposal.md for motivation and the specs for the required behavior.

## Goals / Non-Goals

**Goals:**

- Reach parity with the Tauri app in Electron, then remove Tauri in the same change.
- Add an embedded browser host behind the runtime's existing browser-host seam, so the browser tools and session rules do not fork.
- Keep a single relay protocol (CDP), so the streamed presentation of an embedded tab reuses `ChromeSession` unchanged.

**Non-Goals:**

- A desktop app with no server or runner, or a renderer other than the web client. GPUIX stays a separate client.
- Running the embedded host for a runner on another machine (a relay over the network).
- Auto-update, code signing and notarization. They are a follow-up; the CI produces unsigned installers as today.
- Enrolling the local runner against a remote server. In remote mode the app starts no runner (see Decisions).

## Decisions

### 1. `packages/desktop`: Electron main + preload, with the server binary in `extraResources`

The app lives in a workspace package (`packages/desktop`), written in TypeScript and bundled with `bun build` for the main and the preload. It is packaged with `electron-builder` for nsis, deb, rpm, AppImage and dmg.

The server stays the Bun-compiled binary produced by a renamed `scripts/build-server-binary.ts`, without Tauri's target-triple naming. It ships in `extraResources` and is spawned with `child_process.spawn`. The runner is the same binary started in runner mode, or a second compiled entry if a mode switch is not clean; decided in task 2.1.

_Alternatives:_ run the server inside Electron's Node. Rejected: the server depends on Bun (`bun:sqlite`, `Bun.serve`), and the runner must stay a separate process (CLAUDE.md, Deployment Architecture). Electron Forge: rejected, because `electron-builder` alone handles the extra resources, the Linux formats and the GitHub release that the current workflow needs.

### 2. The window loads the server's origin; the transport is same-origin

The client window does `loadURL(serverOrigin)`. The server already serves the client bundle (`hosts/bun/assets.ts`), so the compiled binary must embed or locate `packages/client/dist`; that is task 2.2. The client then runs as in a browser (`hostMode: 'browser'` for the transport). `HostMode 'tauri'` and its endpoint branch are removed. Desktop presence is a separate fact, `window.funnyDesktop` exposed by the preload, read once by the platform layer (`create-web-platform.ts`) and offered as a platform capability. Components never check the global.

This gives cookies, CORS and CSP the same behavior as the web client, and makes remote server mode only a different origin.

_Alternative:_ load `file://` or a custom protocol plus `localhost:3001` (the Tauri model). Rejected: a cross-origin client with cookie and CORS exceptions (`tauri://` in `setup-middleware.ts`) for no gain.

### 3. Drop the local PTY and the font lister

Desktop terminals use runner PTY sessions, the path the web client already takes (`type: 'pty'`). That removes `node-pty` and its per-Electron-ABI rebuilds. Fonts come from `queryLocalFonts()`. The main process grants `local-fonts` in `setPermissionRequestHandler` only for the client window's origin.

_Trade-off:_ a terminal now needs a runner. With the local runner on by default (Decision 4), that holds whenever the bundled server is used.

### 4. The app starts a local runner with the bundled server; never in remote mode

With the bundled server the app starts a runner connected to it (`TEAM_SERVER_URL=http://127.0.0.1:<port>`, the shared `RUNNER_AUTH_SECRET` from the env bootstrap). It passes the runner the relay address and token through environment variables (`FUNNY_DESKTOP_RELAY`, `FUNNY_DESKTOP_INSTANCE`).

In remote mode the app starts no runner, since enrollment against a remote server is out of scope. A runner the user started on the same machine and OS user still finds the relay through the descriptor file `<data dir>/desktop-relay.json`, mode `0600`, rewritten at each start and deleted on quit.

_Security note:_ any process of the same OS user can read the descriptor. That process can already read the app's profile directory and cookies, so the file adds no new reach. Other OS users and remote processes cannot reach the relay: it is loopback only, it needs the token, and the file is unreadable to them.

### 5. CDP relay over `webContents.debugger`, never `--remote-debugging-port`

The relay emulates a Chromium browser endpoint, as validated by the spike:

- Browser-level `Browser.*`, `Target.*` and `Storage.*Cookies` are answered by the main process. `Target.createTarget` creates a tab, `Target.createBrowserContext` an in-memory partition, and every target carries a `browserContextId` (the default context gets a fixed id). `Target.attachToBrowserTarget` opens browser sessions whose events go out on that session.
- Page-level traffic goes to the tab's `webContents.debugger` in flat mode. Child sessions (OOPIF frames, workers) are the debugger's own sessions.
- **Two endpoint shapes under the token prefix:** `/devtools/browser` for Playwright `connectOverCDP`, and `/json/list` + `/devtools/page/<targetId>` for `ChromeSession` (`chrome-remote-interface`). A page endpoint accepts only tab ids, so the streamed presentation and panel input work without changing `@funny/core/chrome`.
- **Hardening:** a 64-character random token per start, compared in constant time; loopback bind; a refused `Browser.close`; unknown browser methods refused (logged at debug level); a maximum message size; the client window's `webContents` never attached.

`--remote-debugging-port` is rejected: it exposes every `webContents`, funny's window included, with no token.

The relay is a module of `packages/desktop` (`relay/`) with unit tests against a fake debugger, plus an integration test that runs the spike's Playwright checks in CI under `xvfb-run`.

### 6. Runtime: an embedded host behind the `BrowserHost` seam

`BrowserHostPool` gets a host factory. When `FUNNY_DESKTOP_RELAY`, or a valid descriptor, is present, the embedded browser is not turned off, and the relay answers a health probe, the pool returns an `EmbeddedBrowserHost`. It connects with `connectOverCDP(relay)` and implements `newTab` / `close` with the same `BrowserTab` result. Otherwise the pool keeps today's headless host. The choice is made when a session opens and is stored in the session record as `host: 'embedded' | 'headless'` plus `desktopInstanceId`, which is sent in the `browser-session:*` events.

Differences the embedded host absorbs:

- `newWindowPage`, which uses `Target.createTarget` with `newWindow`, maps to a plain new tab.
- The user agent is set on the partition (`session.setUserAgent`) to `Chrome/<major>.0.0.0` without `Electron/` or the app name, and is reported by the relay's `Browser.getVersion`.
- **Viewport:** headless sessions use a fixed 1920×1080. An embedded tab's viewport is the panel's area. While no panel shows it, the tab keeps its last size, or 1280×800 if it was never shown. Coordinates in tool results already refer to the current viewport.
- When the relay disconnects, because the app quit, `onHostExit` fires as for a Chromium exit and the sessions close (spec: Desktop app quits during a session).

_Alternative:_ a second tool server for the embedded browser. Rejected: it would duplicate `browser-tools.ts` and the session rules.

### 7. Presentation: native only in the hosting app instance

The client compares the session's `desktopInstanceId` with `funnyDesktop.instanceId`. When they match and the user did not pick "streamed", `BrowserViewport` renders a placeholder `div`. A `ResizeObserver` and the window's zoom factor send its rectangle (CSS pixels × zoom) to the main process through `funnyDesktop.browser.setBounds(targetId, rect | null)`. Every other viewer renders today's canvas from `ChromeSession` frames through the same relay.

### 8. Background tabs stay visible outside the window

The spike showed that `setVisible(false)` stops painting, so screenshots wait forever, and that Electron 45 has no `incrementCapturerCount`. A tab that is not shown is therefore kept visible at its size with bounds outside the window's content area (negative x). Every tab gets `setBackgroundThrottling(false)`, and the app sets the switches `disable-renderer-backgrounding` and `disable-backgrounding-occluded-windows`. Each tab loads `about:blank` on creation, because a view that never navigated answers no page commands.

_Cost:_ background tabs keep using CPU. They are capped like today's sessions (`MAX_SESSIONS` per runner), and idle sessions still close after the idle period.

### 9. Overlays: a still frame replaces the live tab while something covers it

A native view always draws above HTML. Antigravity solves this with a z-order controller of about 3,700 lines; this design takes a smaller approach.

- The client tracks "something covers the browser area": Radix portals open (menus, popovers, dialogs, selects), toasts intersecting the area, and annotation or inspect tools active. These are counted by a small registry fed from the shadcn wrappers in `components/ui/` and from the panel tools.
- While covered, the client asks the main process for a still frame (`webContents.capturePage()` of that tab), draws it in the placeholder, then sends `setBounds(null)`. When the cover goes away, the live view is placed back.
- The annotation tools then work as on a streamed session. Their `inspect-at` / `inspect-rect` calls already go to the runner, and the coordinates map one-to-one to the placeholder.

_Trade-off:_ the page looks frozen while a menu is open. That is acceptable, and the same compromise Antigravity makes for most overlays.

### 10. Preview and annotator windows

The dev-server preview opens through the Browser Panel (`browser_open`-equivalent on the thread's session), so it is embedded or streamed by the normal host selection. The external annotator window is removed: its capture flow is the panel's Pin, Region and Draw tools, which already exist, and `injected/annotator.js` is deleted.

## Risks / Trade-offs

- [Electron 45's `webContents.debugger` lags behind Playwright's CDP use in a future Playwright upgrade] → The relay integration test runs in CI on every Playwright or Electron bump, and the relay logs unknown methods.
- [z-order: a portal not built from the shadcn wrappers covers the tab unnoticed] → All overlays come from `components/ui/*` (UI rules). Add a `fitness:` check that fails on a direct `@radix-ui/*-portal` import outside `components/ui/`.
- [Wayland and HiDPI rectangle mismatch between CSS pixels and native bounds] → Bounds are computed with `webFrame` zoom in the preload and covered by a manual check on X11 and Wayland, plus Windows and macOS HiDPI before release.
- [Installer size grows by about 100 MB] → Accepted. This is the cost of having CDP everywhere (proposal).
- [The relay token leaks through the runner's environment to agent processes] → The runner removes `FUNNY_DESKTOP_RELAY` and `FUNNY_DESKTOP_INSTANCE` from `buildChildEnv` for agents, terminals and commands. A test asserts it.
- [A same-user process drives the embedded browser] → Same reach it already has over the profile (Decision 4). Documented in INSTALL.md next to "Runners are not sandboxed".

## Migration Plan

1. Land `packages/desktop` with parity (phases 1 and 2 of tasks) while `src-tauri` still builds, and publish one Electron prerelease built from CI.
2. Land the embedded browser (phases 3 and 4) behind the desktop setting, on by default.
3. Remove Tauri (phase 5) in the same change before archive. A Tauri install is not migrated in place. Both apps read the same `~/.funny` data directory, so a user installs the Electron app and uninstalls the Tauri one, and data, settings and the admin password file carry over.

Rollback: before step 3, the Tauri workflow still exists and can build from the previous tag.
