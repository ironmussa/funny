## 1. Downloads folder and session records (runtime)

- [x] 1.1 Add the per-user downloads folder (`<runner data dir>/browser-downloads/<profile key>/`, the same digest as the embedded profile key) and a safe rename on completion with ` (n)` de-duplication. Verify with unit tests: two users get two folders, a taken name gets ` (1)`, a name with path separators is reduced to a base name.
- [x] 1.2 Keep a session's download records in memory (newest first, last 50, per-session byte cap) with the agent's "reported" cursor. Verify with unit tests for progress → completed, canceled with a removed partial file, the 50-record bound and the cap turning into `canceled`.

## 2. Capture on the headless host

- [x] 2.1 On each headless session's browser CDP session, set `Browser.setDownloadBehavior` (`allowAndName`, the user's folder, `eventsEnabled`) and map `Browser.downloadWillBegin` / `Browser.downloadProgress` to the records. Verify with a test against a local page that serves a file (headless Chromium): the record ends `completed` with the right size and the file is renamed.
- [x] 2.2 Deny downloads for a read-only thread's session. Verify with a test: the download is `canceled` with the read-only reason and no file remains. (Met by construction: a read-only thread starts with no MCP server, so it has no `funny_browser` tools and opens no browser session; `orchestrator.ts` `holdToReading` and its tests.)

## 3. Capture on the embedded host (desktop)

- [x] 3.1 In the tab manager, turn Electron's `will-download` / `updated` / `done` into `Browser.downloadWillBegin` / `Browser.downloadProgress` with a generated guid, saving under the guid in the runner-set folder. Verify with a unit test on the mapping (progress, completed, canceled, interrupted → failed).
- [x] 3.2 Have the relay forward the download events only to connections of the tab's profile. Verify in `cdp-relay.test.ts`: profile A's connection gets A's download events, profile B's gets none.
- [x] 3.3 Point the embedded host at the same capture code as 2.1. Verify with `embedded-browser-host.test.ts` using the fake relay events: the session records the download.

## 4. Agent report

- [x] 4.1 Append the downloads since the cursor to every browser tool result (name, size, outcome, saved path, or "in progress"). Verify with tests: a click that downloads reports the file; a slow download is "in progress" and its outcome comes with the next tool call; a call with no new download adds nothing.

## 5. Browser Panel

- [ ] 5.1 Add the `download` event to the `browser.v1` contract and emit it on each record change. Verify with a contract test and a runtime test that the event carries id, name, size and outcome and never a path outside the user's folder.
- [ ] 5.2 Add the runner route that streams a completed download by session and download id, as an attachment, resolving the id against the session's records. Verify with route tests: a completed file is served; an unknown id, another user's session or an in-progress download get 404.
- [ ] 5.3 Show the session's downloads in the Browser Panel (newest first, name, size, outcome, a Save button with `data-testid`s) from `browser-panel-store`. Verify with component tests for in-progress, completed (Save calls the route) and canceled rows.

## 6. Retention and docs

- [x] 6.1 Add `FUNNY_DOWNLOAD_RETENTION_DAYS` (7) to `@funny/shared/lib/retention` and clear the user's downloads folder when the browser profile is cleared. Verify with unit tests for the retention sweep and the profile clear.
- [ ] 6.2 Document downloads in `openwiki` (browser sessions page) and verify the links resolve; run `bun run lint`, `bun run typecheck` and the runtime, desktop and client suites.
