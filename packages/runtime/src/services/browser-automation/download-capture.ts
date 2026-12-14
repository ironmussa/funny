/**
 * Capture a browser host's downloads over CDP (openspec `browser-downloads`):
 * both hosts (the headless Chromium and the desktop app's relay) answer
 * `Browser.setDownloadBehavior` with `eventsEnabled` and send
 * `Browser.downloadWillBegin` / `Browser.downloadProgress`, so one path serves
 * both. Files are saved under their guid in the user's folder; the session
 * layer gives them their name when they complete.
 */
import { mkdirSync } from 'node:fs';

import { ResultAsync } from 'neverthrow';
import type { Browser } from 'playwright';

export type DownloadEvent =
  | { kind: 'begin'; guid: string; url: string; suggestedFilename: string; frameId?: string }
  | {
      kind: 'progress';
      guid: string;
      receivedBytes: number;
      totalBytes: number;
      state: 'inProgress' | 'completed' | 'canceled';
    };

export interface DownloadCapture {
  /** Cancel one download (the session went over its byte cap). */
  cancel(guid: string): Promise<void>;
  detach(): Promise<void>;
}

/** Save the host's downloads under their guid in `dir` and report each event. */
export function attachDownloadCapture(
  browser: Browser,
  dir: string,
  onEvent: (event: DownloadEvent) => void,
): ResultAsync<DownloadCapture, Error> {
  return ResultAsync.fromPromise(
    (async () => {
      mkdirSync(dir, { recursive: true });
      const cdp = await browser.newBrowserCDPSession();
      cdp.on('Browser.downloadWillBegin', (p) =>
        onEvent({
          kind: 'begin',
          guid: p.guid,
          url: p.url,
          suggestedFilename: p.suggestedFilename,
          frameId: p.frameId,
        }),
      );
      cdp.on('Browser.downloadProgress', (p) =>
        onEvent({
          kind: 'progress',
          guid: p.guid,
          receivedBytes: p.receivedBytes,
          totalBytes: p.totalBytes,
          state: p.state,
        }),
      );
      await cdp.send('Browser.setDownloadBehavior', {
        behavior: 'allowAndName',
        downloadPath: dir,
        eventsEnabled: true,
      });
      return {
        cancel: async (guid: string) => {
          await cdp.send('Browser.cancelDownload', { guid }).catch(() => {});
        },
        detach: async () => {
          await cdp.detach().catch(() => {});
        },
      };
    })(),
    (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  );
}
