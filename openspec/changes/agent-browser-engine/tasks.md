# Tasks

## 1. Spike on a dev instance

- [x] 1.1 Install the pinned `agent-browser` and its Chrome for Testing under a scratch directory, open a page with `--session s1 --profile <dir>`, and record in `design.md` the measured latency of `snapshot --json`, `click @eN --json` and `get box @eN --json` (D1 threshold 150 ms per call)
- [x] 1.2 Verify that a second persistent session of the same profile can run as a tab of the first daemon with its own tab binding (D3), and write the exact commands found into `design.md`
- [x] 1.3 Connect a Node WebSocket client without `Origin` to the daemon's stream port, receive `frame`/`url`/`status` messages, send a click with `input_mouse`, and note the message shapes in `design.md` (D4)
- [x] 1.4 Verify how a pending `alert`/`confirm` is reported (stream message or `dialog` status) and how a download's start and outcome are reported, and update the two matching risks in `design.md` with what was found

## 2. Engine adapter and install

- [x] 2.1 Add `services/browser-engine/agent-browser.ts`: binary resolution, per-user `AGENT_BROWSER_NAMESPACE` and `0700` socket directory, session naming from the session id, `--json` command runner through `execute` returning `ResultAsync`, zod parsing of each used result; unit tests with a fake binary cover argument building, timeout, non-zero exit and malformed JSON
- [x] 2.2 Install the pinned `agent-browser` and its Chrome under `~/.funny/provider-tools` on first use, with a background activity and `doctor` output on failure; test the version check and the "already installed" path with a fake filesystem
- [ ] 2.3 Add `agent-browser` and `ffmpeg` to `railpack.json` and the sandbox templates (done: Chrome's libraries and `ffmpeg` in `railpack.json`, the binary through the runtime's optional dependency, Chrome and `ffmpeg` preinstalled in sandbox templates); verify with `agent-browser --version` in a Railway build log and a sandbox start
- [x] 2.4 Add the `FUNNY_BROWSER_ENGINE` selection (default `playwright`, `services/browser-engine/engine.ts`, read at the runner's start); test that each value selects its engine, an unknown value fails the runner's start with a clear message, and `BrowserSessionManager` refuses to open a Playwright session on a runner set to `agent-browser` (the `BrowserEngine` interface itself lands with its first implementation in 3.1)

## 3. Sessions, profiles and isolation

- [x] 3.1 Add the session-level `BrowserEngine` interface (what the tools, panel routes and thread lifecycle need from a session; D9) and implement open / close / idle close on the `agent-browser` engine: one persistent daemon per user (`--profile <user dir>/browser-profile`, `--download-path`, `--idle-timeout`, `--content-boundaries`, `--max-output`), extra persistent sessions as tabs, ephemeral sessions as profile-less daemons; Chrome installed once per runner process on the first open (`installAgentBrowser` behind a shared in-flight promise, D8); tests with the fake binary cover the three cases and close
- [x] 3.2 Test isolation: two users on one runner get distinct namespaces, socket directories (mode `0700`), profiles and download folders, and a session id of one user never maps to the other's daemon
- [x] 3.3 Read-only threads start their sessions with `--action-policy` denying downloads; test that the policy file is written and passed only for read-only threads (the policy refuses the `download` command only; a click download is refused in 5.4)

## 4. Panel on the new engine (D4: funny's `ChromeSession` over the session's CDP)

- [x] 4.1 `ChromeSession` reports main-frame navigation and JavaScript dialogs and answers a dialog; the engine keeps each session's DevTools URL and builds its tab's page URL (`pageDevtoolsUrl`); checked against real agent-browser and Chrome for a persistent and an ephemeral session (frames, navigation, a click, an alert)
- [x] 4.2 Generalize the session record so its Playwright parts (`host`, `tab.page`, popups, audio, tab close) belong to the Playwright engine, and open, attach, close and reap `agent-browser` sessions through `AgentBrowserEngine` in `BrowserSessionManager` (lift the `assertPlaywrightSessions` refusal); the existing manager tests pass on the Playwright engine and new ones cover open, panel attach, input, navigation, dialog and close on a fake engine
- [x] 4.3 Reconnect the panel's `ChromeSession` when the session's daemon or Chrome restarts, and close the session with a reason when it cannot; test both paths

## 5. Agent tools on the new engine

- [x] 5.1 Port `browser_open`, `browser_navigate`, `browser_snapshot` (with screenshot), `browser_status`, `browser_resize`, `browser_close` to the engine, keeping the `eN` refs and funny's generation counter (D6); the existing `browser-tools` tests run against both engines and pass
- [x] 5.2 Port `browser_act` (all actions, upload path check) and `browser_wait_for`, emitting agent actions with the element's centre from `get box` (D5); tests cover a ref action, a coordinate action and a failed box lookup that still acts
- [x] 5.3 Port `browser_evaluate`, `browser_dialog`, `browser_set_appearance`, `browser_recording_start/stop` per the spike's findings (done, tested on both engines), and page audio (the panel's mute switch is recorded but not applied on the agent-browser engine yet); tests cover truncation, `evaluate-failed`, a pending dialog in `browser_status`, and recording saved in the thread's directory
- [x] 5.4 Rebuild download capture and reporting on what 1.4 found (and refuse a read-only session's click downloads, which the action policy does not stop), keeping the tool result and panel list of `browser-downloads`; tests cover completed, canceled (read-only) and same-name downloads
- [x] 5.5 Shared control: agent tools that change the page are refused while the user controls the session, on the new engine too; test with the existing control-change scenarios
- [x] 5.6 Follow popups on the agent-browser engine (a page's `window.open` / `target=_blank` becomes the session's active tab and returns to the opener when it closes, as the Playwright engine does); un-skip the popup tests of `browser-tools.integration.test.ts` for it
- [x] 5.7 Pass a read-only thread's flag from the browser tools to the engine (`OpenEngineSessionOptions.readOnly`), so its session gets the action policy and its downloads are refused; today read-only threads get no MCP servers, so no such session opens

## 6. Feedback tools

- [x] 6.1 Add `browser_console` and `browser_errors` (with `clear`), page text inside untrusted-content markers (and fill the session's `consoleErrors`, which only the Playwright engine fills today); tests cover a log after a click, a thrown error, and a message that imitates a tool result
- [x] 6.2 Add `browser_network` with URL filter and `failed` only; tests cover the 500 vs 200 scenario
- [x] 6.3 Add `browser_diff` (snapshot and screenshot, `baseline`, `no-baseline`); tests cover the heading change scenario and the missing baseline
- [x] 6.4 Add `browser_highlight` and `browser_vitals`; tests cover a highlight by ref and vitals on a loaded page
- [x] 6.5 Render the feedback tools as tool cards in the thread view (console/errors list, network table, diff image or lines); component tests per card, with `data-testid`s (done in the generic MCP tool card: titles, one-line summaries, page content as a labelled code block the page cannot break out of, the diff image; no bespoke table or new component, so no new `data-testid`)
- [x] 6.6 Document the new tools in `openwiki/architecture/agent-execution.md` and the browser tool descriptions the agent reads

## 7. Desktop app and client on the streamed panel

- [ ] 7.1 With `FUNNY_BROWSER_ENGINE=agent-browser`, the desktop app stops offering its relay (no descriptor written) and the client always uses the streamed viewport; test that `useNativeEmbeddedTarget` returns null and no relay starts
- [ ] 7.2 The dev-server preview in the desktop app opens in the streamed Browser Panel; test the preview action with and without an open session

## 8. Rollout and removal

- [ ] 8.1 E2E on a dev instance with `FUNNY_BROWSER_ENGINE=agent-browser`: sign in to a site in the panel, agent opens it signed in, acts with the overlay visible in the desktop app and the web client, uses each feedback tool, downloads a file; record the result and screenshots in the change folder
- [ ] 8.2 Flip the default to `agent-browser`, deploy runner and server to Railway, repeat 8.1's checks there
- [ ] 8.3 Delete the Playwright hosts (`BrowserHost`, `EmbeddedBrowserHost`, `BrowserHostPool`, `profile-version.ts`), the desktop app's embedded browser and relay, the client's native viewport and switch, and the engine switch; `bun run lint`, `bun run typecheck` and the runtime, desktop and client test suites pass
- [ ] 8.4 Update `CLAUDE.md` (desktop package description, runner trust notes about the CDP relay) and `openwiki` pages that describe the embedded browser and relay
