/**
 * A browser's downloads over CDP, from its browser-level DevTools URL
 * (`ws://127.0.0.1:<port>/devtools/browser/<id>`): what the runner uses for a
 * browser it did not launch through Playwright (openspec `agent-browser-engine`,
 * task 5.4). `allowAndName` saves every file under its guid in `dir`, so two
 * files of one name never replace each other; the caller names each file when
 * it completes. Same events as the Playwright engine's capture.
 */
import { mkdirSync } from 'node:fs';

import CDP from 'chrome-remote-interface';
import { ResultAsync } from 'neverthrow';

export type BrowserDownloadEvent =
  | { kind: 'begin'; guid: string; url: string; suggestedFilename: string; frameId?: string }
  | {
      kind: 'progress';
      guid: string;
      receivedBytes: number;
      totalBytes: number;
      state: 'inProgress' | 'completed' | 'canceled';
    };

export interface BrowserDownloads {
  /** Cancel one download (a read-only session, or over the byte cap); fails when the browser refuses. */
  cancel(guid: string): ResultAsync<void, Error>;
  detach(): Promise<void>;
}

function asError<T>(cause: T): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/** Save the browser's downloads under their guid in `dir` and report each event. */
export function attachBrowserDownloads(
  browserUrl: string,
  dir: string,
  onEvent: (event: BrowserDownloadEvent) => void,
): ResultAsync<BrowserDownloads, Error> {
  return ResultAsync.fromPromise(
    (async () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const client = await CDP({ target: browserUrl, local: true });
      client.Browser.downloadWillBegin((p) =>
        onEvent({
          kind: 'begin',
          guid: p.guid,
          url: p.url,
          suggestedFilename: p.suggestedFilename,
          frameId: p.frameId,
        }),
      );
      client.Browser.downloadProgress((p) =>
        onEvent({
          kind: 'progress',
          guid: p.guid,
          receivedBytes: p.receivedBytes,
          totalBytes: p.totalBytes,
          state: p.state,
        }),
      );
      await client.Browser.setDownloadBehavior({
        behavior: 'allowAndName',
        downloadPath: dir,
        eventsEnabled: true,
      });
      return {
        cancel: (guid: string) =>
          ResultAsync.fromPromise(client.Browser.cancelDownload({ guid }), asError),
        detach: async () => {
          await client.close().catch(() => {});
        },
      };
    })(),
    asError,
  );
}
