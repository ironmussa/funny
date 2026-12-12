# Phase 0 spike — Electron embedded browser driven over CDP

Throwaway prototype for the desktop move from Tauri to Electron. It is not a workspace
package and nothing here ships. Run date: 2026-12-12, Linux (X11 + Wayland session),
Electron 45.7.0 (Chromium 156), `playwright-core` 1.61.1 (the runtime's version).

**Question:** can the runner's browser tools, which drive a headless Chromium with
Playwright `connectOverCDP` (`packages/runtime/src/services/browser-automation/browser-host.ts`),
drive instead browser tabs that are native `WebContentsView`s inside the desktop app's
window, Antigravity style, without exposing the app's own window (funny's UI, with the
user's session) to anything on the machine?

**Answer: yes.** 23/23 checks pass (`node run-spike.mjs`).

## What it models

- `main.mjs` (Electron main): one window standing in for funny's UI, browser tabs as
  `WebContentsView`s placed in a rectangle below its header, and a **CDP relay**: a
  loopback HTTP/WebSocket server behind a random token in the path that emulates a
  Chromium browser endpoint over `webContents.debugger`.
  - Browser-level `Browser.*`, `Target.*` and `Storage.*cookies` are answered by the relay:
    `Target.createTarget` creates a tab, `Target.createBrowserContext` an in-memory
    partition (Playwright's ephemeral `newContext()`), the default context is the
    `persist:` partition (logins survive), cookies go through `session.cookies`.
  - Page-level traffic is forwarded to the tab's `webContents.debugger` in flat-session
    mode; child sessions (cross-origin iframes, workers) are the debugger's own sessions.
  - Only tabs are targets. The host window is never listed, attached to or closed.
- `run-spike.mjs` (stands in for the runner): launches Electron, connects with
  `chromium.connectOverCDP(<relay>)` and exercises what `browser-tools.ts` uses.

## Results

| Check                                                                       | Result               |
| --------------------------------------------------------------------------- | -------------------- |
| `connectOverCDP` to the relay                                               | pass                 |
| `context.newPage()` → a new `WebContentsView` tab                           | pass                 |
| `goto` + `waitForLoadState`                                                 | pass                 |
| `ariaSnapshot({ mode: 'ai' })` with `[ref=…]` (browser_snapshot)            | pass                 |
| `fill` / `click` by locator                                                 | pass                 |
| `mouse.click` / `keyboard.type` / `keyboard.press` at coordinates           | pass                 |
| `mouse.wheel`                                                               | pass                 |
| `evaluate`                                                                  | pass                 |
| dialogs (`page.on('dialog')`, browser_dialog)                               | pass                 |
| `window.open` popup → another tab of the same context                       | pass                 |
| cross-origin iframe (OOPIF child session)                                   | pass                 |
| `setInputFiles`                                                             | pass                 |
| `addInitScript` + `exposeBinding` (as `page-audio.ts`)                      | pass                 |
| `screenshot` of the visible tab                                             | pass                 |
| `screenshot` + click on a **background** tab                                | pass (see finding 1) |
| `newCDPSession` + `Target.getTargetInfo` (as `targetIdOf`)                  | pass                 |
| `Page.startScreencast` through the relay (the streaming path still works)   | pass                 |
| ephemeral `browser.newContext()`: cookies isolated from the default context | pass                 |
| persistent context cookies                                                  | pass                 |
| isolation: host window not in `Target.getTargets`                           | pass                 |
| isolation: `Target.attachToTarget` on the host window refused               | pass                 |
| isolation: wrong token → 401                                                | pass                 |
| `page.close()`                                                              | pass                 |

No browser-level method Playwright sent was left unanswered (`UNKNOWN_METHODS=[]`).

## Findings that shape the design

1. **A hidden `WebContentsView` paints nothing.** With `view.setVisible(false)` for the
   tabs the user is not looking at, `page.screenshot()` on such a tab waits for a frame
   forever (`SPIKE_HIDE=hidden node run-spike.mjs` → 22/23, the background check times
   out). `webContents.incrementCapturerCount`, the old fix, is gone in Electron 45.
   What works: background tabs stay visible at the same size but **outside the window's
   bounds**, plus `setBackgroundThrottling(false)` and the `disable-renderer-backgrounding`
   / `disable-backgrounding-occluded-windows` switches. The real panel must do the same
   when it is closed or another view is shown (the agent keeps working in it).
2. **A view must have navigated before page commands answer.** A `WebContentsView` that
   never loaded a URL has no renderer, and `Page.enable` queues forever. Load `about:blank`
   on creation.
3. **Playwright's protocol expectations the relay must meet:** every target carries a
   `browserContextId` (the default context too: a fixed id), `Target.attachToBrowserTarget`
   opens a browser session whose `Target.attachedToTarget` events go out on that session
   (not the root one, or Playwright sees a duplicate target), and
   `Storage.getCookies/setCookies/clearCookies` take a `browserContextId`.
4. **`--remote-debugging-port` is not needed** and should not be used: it would expose
   every `webContents`, the funny window included, to any local process without a token.
   The relay over `webContents.debugger` exposes only the tabs.

## Not covered (left for the real phases)

- The real `browser-host.ts` / `browser-tools.ts` against the relay (here: the same
  Playwright calls, not the runtime code). It creates tabs in a new window
  (`newWindowPage`, `Target.createTarget` with `newWindow`), which the relay treats as a
  plain new tab.
- macOS and Windows; downloads (`Browser.setDownloadBehavior` is accepted, not wired);
  permission prompts, HTTP auth, file choosers opened by the user; real sites with logins.
- Overlays: funny's menus and dialogs drawn above the native view (the z-order problem).
- Relay hardening: per-runner token handed only to the runner the app started, message
  size limits, audit.
