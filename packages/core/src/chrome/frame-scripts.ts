import type CDP from 'chrome-remote-interface';
import { ResultAsync } from 'neverthrow';

/** The part of a CDP client this module uses. */
export type FrameCdpClient = Pick<CDP.Client, 'send' | 'on'>;

const AUTO_ATTACH = {
  autoAttach: true,
  // A new frame waits until the script is in place, so it runs before the frame's own.
  waitForDebuggerOnStart: true,
  flatten: true,
  // Frames only: a worker held at its start by a client that ignores it never runs.
  filter: [{ type: 'iframe' }],
};

/**
 * Runs one script in every cross-origin frame of a page. Site isolation puts
 * such a frame in its own process, where neither the page's init scripts nor
 * its `Runtime` reach it: each one is attached as a child session.
 */
export class FrameScripts {
  private source = '';
  /** The attached frames, each with the id of its init script once it is added. */
  private readonly frames = new Map<string, string | null>();
  private following = false;

  constructor(private readonly client: FrameCdpClient) {}

  /** Run `source` in the frames there are and in every later one, replacing the previous script. */
  set(source: string): ResultAsync<void, Error> {
    this.source = source;
    return ResultAsync.fromPromise(this.apply(), (cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
    );
  }

  private async apply(): Promise<void> {
    if (this.following) {
      await Promise.all([...this.frames.keys()].map((id) => this.install(id)));
      return;
    }
    this.following = true;
    this.client.on('Target.attachedToTarget', (event) => {
      this.frames.set(event.sessionId, null);
      void this.install(event.sessionId);
    });
    this.client.on('Target.detachedFromTarget', (event) => {
      this.frames.delete(event.sessionId);
    });
    await this.client.send('Target.setAutoAttach', AUTO_ATTACH);
  }

  /** The commands go out together, in this order; a frame that ends meanwhile fails them. */
  private async install(sessionId: string): Promise<void> {
    const { client, source } = this;
    const previous = this.frames.get(sessionId);
    const [added] = await Promise.allSettled([
      client.send('Page.addScriptToEvaluateOnNewDocument', { source }, sessionId),
      previous &&
        client.send(
          'Page.removeScriptToEvaluateOnNewDocument',
          { identifier: previous },
          sessionId,
        ),
      client.send('Page.enable', {}, sessionId),
      client.send('Runtime.evaluate', { expression: source }, sessionId),
      // Frames inside this one, in yet another process.
      client.send('Target.setAutoAttach', AUTO_ATTACH, sessionId),
      client.send('Runtime.runIfWaitingForDebugger', undefined, sessionId),
    ]);
    const identifier = added.status === 'fulfilled' ? added.value.identifier : null;
    if (this.frames.has(sessionId)) this.frames.set(sessionId, identifier);
  }
}
