# Design

## Context

See proposal.md for why. Today the runner owns one browser host per funny user (`BrowserHostPool`): a headless Chromium it launches (`BrowserHost`, persistent profile per user, Playwright over `connectOverCDP`) or the desktop app's tabs reached through a loopback CDP relay (`EmbeddedBrowserHost`). `BrowserSessionManager` maps one session per thread onto a tab, attaches `ChromeSession` (`@funny/core/chrome`) for screencast frames and input, and emits `browser.v1` browser-session events through the server to the panel. `browser-tools.ts` implements the `browser_*` MCP tools on Playwright pages: an accessibility snapshot with `eN` refs, actions by ref or coordinates, evaluate, dialogs, uploads, appearance, recording, and agent-action events for the overlay (`emitAgentAction`).

`agent-browser` (vercel-labs, Apache-2.0, Rust) runs a daemon per `--session`, reached over a Unix socket in a socket directory (namespaced by `AGENT_BROWSER_NAMESPACE`). Each daemon launches its own Chrome for Testing (`--profile <dir>` for a persistent profile, `--download-path`, `--idle-timeout`, `--headed`), and starts a stream server on `127.0.0.1` that sends JPEG frames with page metadata, URL, status, console and tab messages, and accepts mouse, keyboard and touch input. A server-side WebSocket client that sends no `Origin` header is accepted. Its CLI covers snapshots with `@eN` refs, interaction, waits, screenshots, diffs, recording (needs `ffmpeg`), console, errors, network, highlight, vitals, dialogs, cookies and storage, with `--json` output, plus security controls (`--allowed-domains`, `--action-policy`, `--confirm-actions`, `--content-boundaries`, `--max-output`).

## Goals / Non-Goals

**Goals:**

- One browser engine for every session, on every runner, with the agent's existing tools unchanged in behaviour (see `agent-browser-automation`) and new feedback tools (see `browser-feedback-tools`).
- The panel, the agent overlay and shared control work the same in the web client and the desktop app.
- The member can roll back to the Playwright engine until the old code is deleted.

**Non-Goals:**

- `agent-browser`'s cloud providers (Browserbase, Kernel, …), its dashboard, chat, plugins, auth vault, iOS / Firefox / Lightpanda engines.
- Giving the agent the `agent-browser` CLI or `agent-browser mcp` as a tool.
- Changing the `browser.v1` contract beyond dropping fields that only the embedded host set.

## Decisions

### D1. The runner talks to each daemon through the CLI with `--json`

Every tool call runs `agent-browser --session <name> <command> --json` through `execute` (`@funny/core/git/process`), with a bounded timeout under `AGENT_BROWSER_DEFAULT_TIMEOUT` (25 s). An adapter module (`services/browser-engine/agent-browser.ts`) owns the binary path, the environment, argument building, JSON parsing into typed results (zod) and the mapping of failures to funny's tool errors, returning `ResultAsync`.

- _Measured (spike, 0.45.1)_: median `snapshot --json` 9 ms, `click @eN --json` 65 ms, `get box @eN --json` 4 ms, against a warm daemon; the first `open` (daemon plus Chrome start) takes about 7 s. Well under the 150 ms threshold, so the CLI stays the transport.
- _Alternative_: the stream server's `/api/command` HTTP route. It needs a loopback `Origin`/`Host` pair and is documented for the dashboard, not as a stable API. Rejected for now; the adapter can switch transport without touching callers.
- _Alternative_: keep Playwright and only add feedback tools (`--cdp` attach). Rejected by the member in favour of full replacement.

### D2. Session names and socket directories come from the signed identity, never from the agent

The daemon session name is `s<12 hex of sha256(sessionId)>`, where `sessionId` is the browser session the runner already keys by thread (`thread:<threadId>`); the user's host daemon is `host`. The socket directory is `<DATA_DIR>/ab/<12 hex of sha256(userId)>/sock` with mode `0700`, and `AGENT_BROWSER_NAMESPACE` is the constant `funny` (the directory already separates users), so two funny users of one runner never share sockets, profiles or settings files. Names are hashed because the daemon's socket is `<dir>/namespaces/<namespace>/run/<session>.sock` and a Unix socket path is limited to 108 bytes (104 on macOS); the adapter refuses a path over 100 bytes with `browser-unavailable` rather than letting the daemon fail. The agent's tool calls carry only refs, URLs and text; the runner derives everything else from the spawn's thread and user, as today.

### D3. One daemon per browser session; the profile is per user

Chrome locks a profile to one process (a second `--profile` daemon on the same directory fails with `driver_failed_to_start … SingletonLock: File exists`), so a user's persistent sessions share one Chrome. The spike settled how:

- The runner starts one **host daemon** per user, `funny-host`, that owns Chrome: `agent-browser --session funny-host --profile <user dir>/browser-profile --download-path <downloads> open about:blank`. Its CDP URL comes from `get cdp-url --json` (`data.cdpUrl`, `ws://127.0.0.1:<port>/devtools/browser/<id>`).
- Every persistent funny session is its **own daemon attached to that Chrome**, in its own tab: `agent-browser --session funny-<sessionId> --cdp <cdp-url> --pin-tab tab new <url> --json`. Later commands to that session act only on its tab (checked: a `fill` in one session leaves the other tab's input empty, and stream input of one session reaches only its tab). `--pin-tab` makes a command fail with `tab_gone` instead of moving to another tab if the tab is closed.
- No funny session runs in the host daemon itself, so closing a session (`close` on its daemon) never stops Chrome; the host daemon closes when the user's last persistent session closes or on idle. Closing the host kills Chrome and the attached daemons fail with `CDP connection failed … Connection refused`, which the runner turns into session closed events.
- Attaching over `--cdp` leaves one stray `about:blank` tab per attach; after `tab new` the runner lists the tabs from the host daemon and closes the blank ones that are neither the host's own tab nor a session's. A user's persistent opens run one at a time, so this never closes a tab another open is creating. Checked: two sessions leave exactly three tabs (host + two), two after one closes.
- A host that started but whose `get cdp-url` failed is closed at once, so it does not keep the profile locked.
- Ephemeral sessions get their own profile-less daemon (no host). This mirrors today's "one host per user, one tab per session".
- _Alternative_: one daemon per session always, with a copied profile. Rejected: logins would not be shared back, which is the point of a persistent profile.

### D4. The panel attaches to the session's tab over CDP with funny's `ChromeSession`

The panel keeps funny's own CDP client (`ChromeSession`, `@funny/core/chrome`): screencast, console, errors, network, input, viewport, and, added for this engine, main-frame navigation (`mainFrameNavigated`), JavaScript dialogs (`dialog` / `dialogClosed`) and `handleDialog`, which the Playwright engine got from Playwright's page events. The engine keeps each session's browser DevTools URL (`cdpUrl`: the host's for a persistent session, the daemon's own `get cdp-url` for an ephemeral one), and `pageDevtoolsUrl(cdpUrl, targetId)` gives the page URL `ChromeSession` attaches to. Panel input therefore keeps today's coordinate mapping (`panel-input.ts`), and the recorder keeps receiving the screencast frames. agent-browser serves the agent's tools and feedback; its own stream is not enabled.

- _Checked_ against agent-browser 0.45.1 and Chrome 159, for a persistent (attached) and an ephemeral session: frames arrive, a navigation made by an agent-browser command is reported, a click sent through `ChromeSession` reaches the page, and an `alert` is reported and answered. Chrome accepts the daemon and `ChromeSession` on one page at once, as it does Playwright and `ChromeSession` today.
- The panel's client talks to Chrome, not to the daemon, so a daemon restart does not touch the panel, and agent-browser returns to the pinned tab on its next command. The daemon's `--idle-timeout` counts only agent-browser commands, so the panel's heartbeat touches the daemon (`get url`, at most every 10 minutes) while the panel is in use; otherwise an ephemeral session's Chrome would end under a user who is using it. A panel client that drops is attached again once (not again within a minute); a tab that is gone closes the session with `error`.
- A dialog opened synchronously by an input event holds that event's CDP call until the dialog is answered, so panel input must not wait on it before answering dialogs (it is sent and not awaited in order).
- _Alternative (the first version of this decision)_: relay agent-browser's stream WebSocket (`frame` / `url` / `status`, `input_*`, ack pacing; message shapes in the table below). Rejected after the spike: it would rebuild coordinate scaling, pacing, reconnection, popups and console on a second protocol while `ChromeSession` already does all of them over the same Chrome. The table stays as the record of what the stream sends.

Messages seen on 0.45.1's stream (not used):

| `type`    | Shape                                                                                                                                    | Use                                                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `frame`   | `{seq, data: <base64 JPEG>, metadata: {deviceWidth, deviceHeight, pageScaleFactor, offsetTop, scrollOffsetX, scrollOffsetY, timestamp}}` | frame event; ack with `{type:"ack", seq}`. Sent only when the page changes (a static page sends one frame on connect). |
| `status`  | `{connected, engine, recording, screencasting, viewportWidth, viewportHeight}`                                                           | viewport / session state                                                                                               |
| `url`     | `{url, timestamp}`                                                                                                                       | navigation event and ref invalidation (D6); main frame of the active tab only                                          |
| `tabs`    | `{tabs: [{tabId, targetId, label, title, url, type, active, keep}], timestamp}`                                                          | ignored (the session is pinned to one tab)                                                                             |
| `console` | `{level, text, args: [{type, value}], timestamp}`                                                                                        | live feed for the panel; `browser_console` reads the CLI's buffered `console --json` instead                           |
| `command` | `{id, action, params, timestamp}`                                                                                                        | every CLI command on the daemon, before it runs                                                                        |
| `result`  | `{id, action, success, data, duration_ms, timestamp}`                                                                                    | its result; not used (the runner already has the CLI's answer)                                                         |

Page errors (`throw`) do not appear on the stream; they are read with `errors --json`.

- _Alternative_: a headed `agent-browser` window in the desktop app. Rejected: a separate OS window, and only for the desktop app's own runner.

### D5. The overlay keeps its events; the runner computes the point

Before an action by ref, the runner asks the element's box (`get box @eN --json`) and emits `emitAgentAction` with its centre, as `browser-tools.ts` does with Playwright today; coordinate actions use the given point. If the box lookup fails the action still runs and the overlay shows no point.

### D6. Refs stay funny's contract

The tools keep accepting `eN` and translate to `@eN`. `agent-browser` numbers refs per session without reusing them (after a navigation the next snapshot of the same page returns `e8…e14`, not `e1…`), and an old ref fails with `Unknown ref: eN`, which the runner maps to the stale-ref tool error. The runner keeps its own snapshot generation counter and invalidates refs on main-frame navigation (from the stream's `url` messages), on a newer snapshot and on a controller change, so the `agent-browser-automation` rules about stale refs hold regardless of how `agent-browser` treats its refs.

### D7. Security controls the runner sets

- Read-only threads and sandboxes: `--action-policy` denies `download` and `upload` for read-only threads (see `browser-downloads`). Checked on 0.45.1 with an attached session: the policy refuses the `download` COMMAND (`Action 'download' denied by policy`), but a `click` on a download link still saves the file into the browser's download folder, since the policy gates agent-browser's commands, not Chrome. Refusing a read-only session's click downloads therefore belongs to the runner's own download handling over CDP (task 5.4); read-only threads get no MCP servers today, so no agent reaches a browser from one.
- `--content-boundaries` on for every session, so page text in tool results is marked as untrusted.
- `--max-output` set to funny's existing snapshot truncation limit.
- `--allowed-domains` is not used: it is refused together with `--profile`, and funny has no per-thread domain policy today.
- The binary is installed under the runner's tools directory, not on the agent's `PATH`. The agent shares the runner's OS user, as it does with today's headless Chromium (whose CDP port is on loopback), so this is not a boundary against the agent's own shell; per-user socket directories are the boundary between funny users.

### D8. Install and version

The binary is an exact-pinned optional dependency of the runtime (`agent-browser@0.45.1`, like `agent-desktop`), resolved as `FUNNY_AGENT_BROWSER_BIN`, else the package's native binary, else `agent-browser` on `PATH`; a different version fails closed with `browser-unavailable`. The native binary is in a platform package (`@agent-browser/cli-linux-x64-gnu/bin/agent-browser`); npm's postinstall also copies it to `bin/agent-browser-linux-x64`, which bun (no trusted postinstall) does not, so both places are looked up. On first use the runner runs `agent-browser install` for its Chrome for Testing under `~/.funny/provider-tools/agent-browser`, reported as a `browser.install` background activity; `install` puts Chrome under `$HOME/.agent-browser/browsers/chrome-<version>` (199 MB), so the runner runs it with `HOME` set to the tools directory and starts daemons with `--executable-path` pointing at that Chrome. Daemon sockets live under `$AGENT_BROWSER_SOCKET_DIR/namespaces/<namespace>/run/<session>.sock` (subdirectories are created `0775`, so the `0700` mode of the user's socket directory is what protects them); `close` leaves `<session>.lock` / `.target` files behind, which the runner may ignore. `railpack.json` and the sandbox templates install it (and `ffmpeg` for recording). `agent-browser doctor` output is attached to the first failure.

### D10. The tools drive pages through one `PageDriver` per engine

`browser-tools.ts` keeps every check and message (control, dialogs, funny's stale-ref generations, upload sandbox, agent actions for the overlay) and does its page work through `PageDriver` (`browser-automation/page-driver.ts`): the Playwright driver wraps the session's page and `aria-ref` locators as before; the agent-browser driver runs the session daemon's commands with `@eN` refs. Findings on 0.45.1 that shaped it:

- `--json` goes before the command: behind a `--` boundary (text from the agent) a trailing `--json` is typed into the page.
- `upload` takes its `--` before all operands (`upload -- @e1 <files>`); `fill`, `type`, `select`, `press` and `keyboard type` take it before the text.
- `press` has no selector: a press on a ref focuses it first. A click at coordinates is `mouse move` plus `mouse down` / `mouse up`.
- `eval -b <base64>` answers `{result}`, with `unserializable: "undefined"` for `undefined`; a thrown error is an `Evaluation error:` failure.
- Waits are polled by funny (every 250 ms, bounded by the tool's timeout): agent-browser's action timeout is a daemon setting a command cannot change for itself alone.
- Screenshots come from the panel's `ChromeSession`; the URL is the one it reports.
  The integration suite (`browser-tools.integration.test.ts`) runs on both engines; the agent-browser run needs `FUNNY_AGENT_BROWSER_CHROME`, which also lets an operator point the runner at an installed Chrome instead of downloading one (D8).

### D11. Page audio and popups on the agent-browser engine

- **Audio** (task 5.3): the same in-page hook as the Playwright engine (`page-audio.ts`), installed through the panel's CDP client: `Page.addScriptToEvaluateOnNewDocument` with the state baked in (replaced on each switch, since an init script is fixed when added) plus an evaluation for the loaded documents and their same-origin frames. Cross-origin frames run in other processes this page-level client does not reach, and a popup that a _background_ tab opens is not hooked: their sound is not held on this engine (the Playwright engine holds both).
- **Popups** (task 5.6): the runner watches each agent-browser Chrome's tabs over CDP (`watchBrowserTargets` in `@funny/core/chrome`: `Target.targetCreated` with `openerId`, `Target.targetDestroyed`). A tab the session's active tab opens becomes its tab: `tab <targetId>` moves the session daemon to it (a pinned daemon does not follow a popup on its own, checked on 0.45.1), and the panel attaches to it. A tab a background tab opens joins the background. When the active tab closes, the session returns to the most recent tab behind it. Background tabs close with the session and are never closed as stray blank tabs.
- **Window insets**: a re-attach after a tab switch must not measure the browser UI around the page again: agent-browser re-applies its viewport when its daemon switches tabs, which skewed the measure and narrowed the screencast (1747 px wide for 1920). The first client's measure is kept on the session and reused (`windowInsets`).

### D12. Three modes: embedded, headless, desktop control

The member asked for three ways for the agent to work, all with the user seeing what it does:

- **Embedded** (agent-browser on the desktop app's tabs): chosen automatically when the desktop app on the runner's machine offers its relay, as the Playwright engine chooses its embedded host today (`resolveDesktopRelay`). The app keeps creating the tab (`EmbeddedBrowserHost.newTab` through its own API); the session's daemon attaches to it through the relay (`--cdp <relay> --pin-tab`, then `tab <targetId>`), never creating, listing or closing another tab of the app. The relay stays and keeps exposing embedded tabs only; any CDP method `agent-browser` needs that it refuses is decided by the spike (task 7.1), not opened by default.
- **Headless** (agent-browser's own Chrome): everything else, as built in task groups 3 to 6.
- **Desktop control** (`funny_desktop`, `agent-desktop`): unchanged and separate; it is not a browser mode.
  **Spike on the relay (task 7.2, agent-browser 0.45.1 against the member's running desktop app, a test profile `spike-user`):**
- Works through the relay, attached with `--cdp <browser ws of the user's profile endpoint> --pin-tab`: `tab new` (the app creates the tab; one stray `about:blank` as in headless), `snapshot` with refs, `get title`, `get box`, `eval`, `fill`, `highlight`, `vitals`, `diff snapshot`; the panel's `ChromeSession` attaches and screencasts, and the in-page cursor installs (D13); browser-level download events (`attachBrowserDownloads`) arrive (begin, progress, completed).
- `tab close` refuses the last tab of a browser ("Cannot close the last tab"): the engine closes an embedded tab with `Target.closeTarget` through the relay, as the Playwright engine does today.
- No `Target.targetCreated` with an `openerId` arrived for a `target=_blank` popup, although the popup tab was created: popups in the embedded mode cannot use `watchBrowserTargets` as is (task 7.4).
- On a tab no panel shows (parked off the window, still visible), `click` reported success but no mouse event reached the page (a JavaScript `el.click()` did), `screenshot` hung until its timeout, and a Playwright click on the same tab did not finish either: the problem belongs to the hidden embedded tab, not to agent-browser. Whether clicks and screenshots work once the tab is shown in the panel, and how to make a parked tab take input again, is decided in task 7.3 with the tab shown in the desktop app.

**Embedded mode (task 7.3)**, checked end to end against the member's running app through the real session manager and tools: `browser_open` opens an embedded tab (the panel is told `host: embedded` with the app's instance id, so that app shows it natively), snapshot, a click by ref that changes the page, `browser_console`, the in-page cursor, and closing leaves no tab in the app. The click that did not land in the spike lands here: the session manager attaches the panel's `ChromeSession` at once (viewport set, screencast running), which keeps the parked tab painting. The relay's browser URL ends in `/devtools/browser` with no id; `pageDevtoolsUrl` keeps the relay's path prefix. Ephemeral sessions stay headless even with the app open (an app profile is persistent by nature). When the app is not available, the reason is kept for `browser_open`'s note, as the Playwright engine does.

**Embedded mode, task 7.4 (the tools suite run against the relay):**

- Popups: the app turns `window.open` into a new tab of the same profile with no link to its opener, so the relay announced it without `openerId`. The app now records the opener of a popup tab and the relay sends it (`RelayTab.openerId`), so `CdpPopups` follows it as in headless; this needs a new build of the desktop app to be seen in an installed app.
- Clearing the profile also clears the desktop app's profile (`/clear-profile`), as the Playwright engine does.
- Downloads land in the runner's folder under their guid through the app, as in headless: the app answers `Browser.setDownloadBehavior` and reports Electron downloads as `Browser.downloadWillBegin` / `downloadProgress`. Page audio uses the panel's init script, which reaches embedded tabs.
- **Agent input on a parked tab (solved).** A tab no panel shows was parked wholly outside the window. Chromium stops compositing such a view once its page navigates, so every CDP mouse event (`Input.dispatchMouseEvent`) waited 5 s for an acknowledgement and never reached the page: after a navigation the agent's clicks were lost, on both engines. Found by proxying agent-browser's CDP traffic: that call alone took 5001 ms. The app now parks a hidden tab with only its top-left pixel inside the content area (bottom-right corner), and re-parks it when the window resizes (`computeTabBounds`). In the relay harness with a parked tab: a form submit went from 5 s to 24 ms, and a click after a navigation from lost to 56 ms.
- An embedded session starts at the desktop default viewport (1280×800), not the headless 1920×1080; the screencast test expects the session's starting viewport.
- **Result:** `browser-tools.integration.test.ts` passes on both engines in the embedded mode, against the Electron relay harness (`packages/desktop/scripts/relay-harness.ts` with `HARNESS_PARK=1`, the runner's `FUNNY_DATA_DIR` shared with it): 53 passed, 3 skipped; and in the headless mode with no relay: 53 passed, 3 skipped. CI has no display for Electron, so it runs the headless mode only; the desktop relay suite (`bun run test:integration` in `packages/desktop`) covers the relay itself.

This replaces the first version of this change, which removed the embedded browser and the relay: the native view, the app's logins and the overlay problem below decided against it.

### D13. The agent's actions are drawn inside the page

An overlay on top of the panel (the HTML `AgentPointer` / `AgentActionEffects`) is invisible in the embedded native view, where Electron's tab covers funny's HTML, and is missing from screenshots and recordings. So the pointer and the action effects are drawn **inside the page**, through the panel's CDP client, in every mode: an init script (`Page.addScriptToEvaluateOnNewDocument`, reinstalled on every attach, as the page audio hook) defines an inert overlay (a fixed host element with a closed shadow root, `aria-hidden`, `pointer-events: none`, the top `z-index`), and each agent pointer or action event the runner already emits (`emitPointer`, `emitAgentAction`) is also sent to the page. agent-browser does the same for its recordings (`record start --cursor`: an inert overlay hidden from snapshots), but only while recording a video, so funny draws its own. The panel's HTML pointer is turned off when the page draws one, so the stream never shows two. Limits: a page that covers everything with a higher stacking context could hide it; the overlay is never shown for the user's own input.

### D9. Rollout behind an engine switch, then deletion

`FUNNY_BROWSER_ENGINE=agent-browser|playwright` (runner env, default `playwright` first) selects the engine in `BrowserSessionManager` behind a narrow `BrowserEngine` interface (open session, tool operations, stream attach, close). After the member's E2E pass the default flips to `agent-browser`; a later task deletes the Playwright hosts, the desktop embedded browser and the relay.

## Risks / Trade-offs

- [A CLI process per tool call adds latency (spawn plus socket round trip)] → measure in the spike task; if it exceeds ~150 ms per call, move the adapter to the daemon's HTTP command route behind the same interface.
- [Google and other sites may block sign-in from Chrome for Testing, as they block the embedded Electron browser today] → the member signs in once in the streamed panel with the site's own credentials; recorded as a known limitation in the panel's help.
- [Existing headless and embedded profiles may not open in `agent-browser`'s Chrome version] → new profile directory; members sign in again; the old directories are removed by the existing profile clear action.
- [`agent-browser` is a young project with frequent releases and its own breaking changes] → pinned version, typed parsing of every `--json` result (fail closed with a clear tool error), upgrade only through a funny release.
- [Downloads are not reported, and same-name files are overwritten] → spike: agent-browser reports no download and its own download path replaces a file of the same name. Resolved (task 5.4): the runner watches each agent-browser Chrome over CDP itself (`attachBrowserDownloads` in `@funny/core/chrome`, on the user's host Chrome and on each ephemeral session's own Chrome), with `Browser.setDownloadBehavior` `allowAndName` into the user's downloads folder, the same events and router as the Playwright engine: every file is saved under its guid and named when it completes (`report.csv`, `report (1).csv`), and the agent hears of it as before. A read-only session's download is canceled as it begins, in the router, since the action policy stops only agent-browser's `download` command. Overriding the download behaviour means agent-browser's own `download` command is not used by funny.
- [Dialogs are not on the stream] → spike: an action that opens a dialog returns `data.dialogOpened: true`. `alert` and `beforeunload` are dismissed automatically (`--no-auto-dialog` turns that off); a `confirm` / `prompt` stays open, the action returns after about 5 s, and `dialog status --json` then answers `{hasDialog: true, type, message, defaultPrompt}`; `dialog accept [text]` / `dismiss` answer it. The runner asks `dialog status` after every action whose result has `dialogOpened`, and on each `browser_status`, to keep pending dialogs visible to the agent and the panel; it starts sessions with `--no-auto-dialog` so an `alert` is shown and answered like today rather than dismissed unseen.
- [Losing the native embedded view: streamed frames are less sharp than a native tab] → stream quality and max size configured from the panel's size (`AGENT_BROWSER_STREAM_QUALITY`, `MAX_WIDTH/HEIGHT`).

## Migration Plan

1. Spike (task group 1) on a dev instance: confirm D1 latency, D3 tab sharing, D4 stream relay, dialog and download reporting.
2. Ship the adapter and engine switch with `playwright` as default; deploy runner and server.
3. Member E2E with `FUNNY_BROWSER_ENGINE=agent-browser` on the local runner, then on Railway's runner.
4. Flip the default; one release later delete the Playwright hosts, `@funny/core/chrome` browser use, the desktop embedded browser and relay, and the client's native viewport.
5. Rollback before step 4: set `FUNNY_BROWSER_ENGINE=playwright` and restart the runner. After step 4: revert the deletion commit.

## Open Questions

- Stream quality defaults for a slow link (Railway runner to a remote browser): settle during E2E; it is configuration only.

## Removal of the Playwright engine (task 8.3)

The Playwright engine is deleted: `BrowserHost`, `BrowserHostPool`, the Playwright side of `EmbeddedBrowserHost`, `profile-version.ts`, `profile-lock.ts`, `user-agent.ts`, `download-capture.ts`, `PlaywrightDriver`, `playwright-pages.ts`, the Playwright half of `page-audio.ts`, and the engine switch (`FUNNY_BROWSER_ENGINE`; the runner no longer reads it). What the desktop app needs stays: its embedded tabs and relay, and the runner's relay discovery, now `browser-automation/desktop-relay.ts` (`probeDesktopRelay`, `embeddedProfileEndpoint`, `userProfileKey`). A session's `backend` is `{ session }`, the agent-browser record, with no engine kind. `sessionTargetIds` now counts the session's background tabs, so a download a popup's opener starts behind the active tab belongs to the session, as it did on the Playwright engine.

- What is not carried over: a popup a background tab opens is not held muted (the panel's client is attached to the active tab only), and cross-origin frames' audio is not held (`page-audio.ts`). The test that checked the first one on Playwright is removed.
- The runtime keeps its `playwright` dependency: `@funny/core`'s LLM agent browser tools import it, and the runtime bundles core. The desktop app keeps it for its relay integration script. The test runner runs the project's own `playwright test`.
- The Playwright engine's headless profile (`<data dir>/browser-profiles/<user>/default`) is no longer used; it is left on disk.
