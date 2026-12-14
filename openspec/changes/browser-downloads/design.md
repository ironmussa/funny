# Design

## Context

See proposal.md (Why). The runner reaches both hosts over CDP: the headless host is a Chromium it launches (`BrowserHost`), the embedded host is the desktop app's relay (`EmbeddedBrowserHost`, `packages/desktop/src/relay/cdp-relay.ts`), one profile per funny user (#578). Neither the runtime nor the agent's browser tools (`browser-automation/browser-tools.ts`) handle downloads today. The relay already accepts `Browser.setDownloadBehavior` and the Electron tab manager applies it on `will-download` (cancel on `deny`, save into `downloadPath`), but it emits no download event back.

## Goals / Non-Goals

**Goals:** one capture path for both hosts; files in a per-user folder on the runner; the agent and the panel see the same records.

**Non-Goals:** resuming or retrying downloads; downloads from the funny client window itself; scanning files for malware; syncing files to the server.

## Decisions

### 1. Capture at the CDP layer, not with Playwright's `download` event

The runner sets `Browser.setDownloadBehavior { behavior: 'allowAndName', downloadPath, eventsEnabled: true }` on a browser-level CDP session for each host, and listens to `Browser.downloadWillBegin` and `Browser.downloadProgress`. Both events carry the `guid`, the suggested file name, the URL, and the frame, so a download maps to its page and session.

_Alternative:_ Playwright's `page.on('download')` with `acceptDownloads`. Rejected: it saves into Playwright's temporary artifacts folder and deletes it with the context, it is per context (the embedded default context is shared with the relay's persistent profile), and over `connectOverCDP` to the relay it depends on events the relay does not send. The CDP events are the one contract both hosts can honor.

### 2. The relay synthesizes the CDP download events from Electron

Electron gives a `DownloadItem` (`will-download`, `updated`, `done`), not CDP download events. The tab manager turns them into `Browser.downloadWillBegin` / `Browser.downloadProgress` (`inProgress`, `completed`, `canceled`) with a `guid` it generates, saves under the `guid` in the folder the runner set (as `allowAndName` does in Chromium), and the relay forwards them only to the connections of the tab's profile (as for tab events since #578).

### 3. Per-user folder, renamed on completion

The folder is `<runner data dir>/browser-downloads/<profile key>/`, where the key is the digest the runner already uses for the user's embedded profile. Chromium and the relay save as `<guid>`; on `completed` the runner renames the file to its suggested name, adding ` (n)` when the name is taken, and records the final path. A canceled or failed download's partial file is removed.

### 4. Records live in the session, the agent reads a cursor

The browser session keeps its downloads in memory (newest first, bounded to the last 50) with a "reported to the agent" cursor. Every browser tool result appends the downloads that started or ended since the cursor: name, size, outcome, saved path (or "in progress"). No database row: downloads are as short-lived as the session, and the files outlive it only until retention.

### 5. The panel gets a `browser.v1` event and a runner route

The runner emits a `download` event on the session's `browser.v1` stream on each change. The panel's store keeps the list; "Save" calls a runner route that streams the completed file by session and download id, reached through the existing thread-scoped proxy (so the owner's runner, or the thread's sandbox runner), served as an attachment. The route resolves the id against the session's own records, never a client-supplied path.

### 6. Retention

Downloads join the machine-wide retention in `@funny/shared/lib/retention` as `FUNNY_DOWNLOAD_RETENTION_DAYS` (7 by default). Clearing the browser profile also clears the user's downloads folder.

## Risks / Trade-offs

- [A page triggers many downloads] → the session keeps the last 50 records and a per-session byte cap (default 1 GB); past it, further downloads are denied and reported as `canceled`.
- [Electron's `DownloadItem` has no CDP guid] → the tab manager owns the guid; the relay never lets a client pick the save path, only the runner-set folder.
- [A file name with path separators or reserved names] → the suggested name is reduced to a safe base name before the rename (`resolveDownloadTargetPath` already does this for the embedded host).
- [Serving a downloaded file to the browser] → attachment only, through the proxy that already neutralizes active content types.

## Migration Plan

No data to migrate. Both hosts start capturing on the first session after the runner and desktop app update. An old desktop app (no synthesized events) still saves files into the folder; the runner then reports nothing for that host, as today.
