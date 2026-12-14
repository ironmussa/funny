# Proposal

## Why

When a page in a browser session downloads a file, neither the agent nor the user learns of it. The runtime has no download handling at all: no `acceptDownloads`, no `download` events, no downloads folder. The embedded (Electron) host only cancels a denied download or saves it to the folder a CDP client named, and the headless host leaves it to Chromium's defaults. An agent that clicks "Export CSV" cannot find the file it just asked for, and the user cannot see or fetch it from the Browser Panel. Issue #580 found the gap: the `embedded-browser` spec promised reporting "the same way as headless sessions", and headless sessions report nothing.

## What Changes

- A per-user **downloads folder on the runner**, used by both hosts, so a download lands in one known place whatever host the session runs on.
- The runtime's browser session layer **captures every download** of a session: suggested name, saved path, size, and outcome (completed, canceled, failed), with the page URL it came from.
- The **agent is told**: the browser tool call that caused a download reports it in its result, and a download that finishes later is reported on the agent's next browser tool call.
- The **Browser Panel shows** a session's downloads (name, size, outcome) and lets the user open or save a completed file through the runner.
- **Retention**: downloads are removed when their session's profile is cleared, and by the runner's machine-wide retention, like captures.
- **Sandbox and read-only rules still apply**: a read-only thread's session does not download; a sandbox session keeps its files inside the sandbox.

## Capabilities

### New Capabilities

- `browser-downloads`: where a browser session's downloads are saved, how each one is captured and its outcome recorded, how the agent and the Browser Panel learn of it, and how long the files are kept.

### Modified Capabilities

- `embedded-browser`: "Popups and downloads stay in the embedded browser" points its downloads at the runner's downloads folder and the `browser-downloads` reporting, instead of saying downloads are not reported.

## Impact

- `packages/runtime/src/services/browser-session/` and `browser-automation/` (download capture on both hosts, the per-user folder, the tool result note).
- `packages/desktop/src/embedded-browser/tab-manager.ts` (report the Electron `will-download` item's progress and outcome back through the relay).
- `packages/client/src/components/browser-panel/` and `stores/browser-panel-store.ts` (the downloads list), the browser realtime contract (`browser.v1`) for a download event.
- `@funny/shared/lib/retention` (a downloads retention, next to captures and logs).
- Origin: GitHub issue #580 (CodeRabbit on #577).
