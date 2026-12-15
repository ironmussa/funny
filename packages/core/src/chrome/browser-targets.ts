/**
 * A browser's page targets over CDP, from its browser-level DevTools URL:
 * which tab opened which (popups, `target=_blank`) and which tab closed. For a
 * browser the runner did not launch through Playwright (openspec
 * `agent-browser-engine`, task 5.6), where Playwright's `popup` event is not
 * available.
 */
import CDP from 'chrome-remote-interface';
import { ResultAsync } from 'neverthrow';

export type BrowserTargetEvent =
  | { kind: 'created'; targetId: string; openerId?: string; url: string }
  | { kind: 'destroyed'; targetId: string };

export interface BrowserTargets {
  detach(): Promise<void>;
}

/** Report the browser's page targets as they are created and destroyed. */
export function watchBrowserTargets(
  browserUrl: string,
  onEvent: (event: BrowserTargetEvent) => void,
): ResultAsync<BrowserTargets, Error> {
  return ResultAsync.fromPromise(
    (async () => {
      const client = await CDP({ target: browserUrl, local: true });
      client.Target.targetCreated(({ targetInfo }) => {
        if (targetInfo.type !== 'page') return;
        onEvent({
          kind: 'created',
          targetId: targetInfo.targetId,
          openerId: targetInfo.openerId,
          url: targetInfo.url,
        });
      });
      client.Target.targetDestroyed(({ targetId }) => onEvent({ kind: 'destroyed', targetId }));
      await client.Target.setDiscoverTargets({ discover: true });
      return {
        detach: async () => {
          await client.close().catch(() => {});
        },
      };
    })(),
    (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  );
}

/** Close one tab of a browser through its browser-level DevTools URL (`Target.closeTarget`). */
export function closeBrowserTarget(browserUrl: string, targetId: string): ResultAsync<void, Error> {
  return ResultAsync.fromPromise(
    (async () => {
      const client = await CDP({ target: browserUrl, local: true });
      try {
        await client.Target.closeTarget({ targetId });
      } finally {
        await client.close().catch(() => {});
      }
    })(),
    (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  );
}
