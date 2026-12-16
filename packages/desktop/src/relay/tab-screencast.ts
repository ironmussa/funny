/**
 * One screencast per relay client on a tab that has only one.
 *
 * Chromium gives every CDP client of a page its own session, and every
 * session its own screencast: the runner's panel stream and any other client
 * start, change and stop theirs without touching the others. Electron's
 * `webContents` CDP access is ONE session per tab, and the relay sends every
 * client of the tab through it, so the clients shared a single screencast:
 * - a second `Page.startScreencast` failed with "Screencast is already active"
 *   (a panel re-attach connects its new client before closing the old one,
 *   and the runner's stream settings never applied: blurry frames after a
 *   viewport change);
 * - a client that stopped, or left without stopping, took the others' frames
 *   with it, or left a screencast nobody acknowledged, and the panel froze.
 *
 * The relay therefore keeps the screencast of each client here and runs the
 * tab's real one for all of them: started while any client wants it, with the
 * settings of the client that asked last, stopped when none does. A client
 * gets frames only while its own screencast runs, and a frame is acknowledged
 * to Chromium once, by the first client that acknowledges it.
 */
import { screencastFrameParamsSchema } from './cdp-params.js';
import type { CdpPayload, RelayTab } from './types.js';

const START = 'Page.startScreencast';
const STOP = 'Page.stopScreencast';
const ACK = 'Page.screencastFrameAck';
const FRAME = 'Page.screencastFrame';
const VISIBILITY = 'Page.screencastVisibilityChanged';

/** Commands of the tab's root session that this module answers itself, not the tab. */
function isScreencastCommand(method: string): boolean {
  return method === START || method === STOP || method === ACK;
}

/** Events of the tab's root session that only the clients with a screencast receive. */
function isScreencastEvent(method: string): boolean {
  return method === FRAME || method === VISIBILITY;
}

/** Chromium's answer to a client that starts a screencast it already runs. */
const SCREENCAST_ALREADY_ACTIVE = 'Screencast is already active';

type SendCommand = (method: string, params: CdpPayload) => Promise<CdpPayload>;

function sameSettings(a: CdpPayload, b: CdpPayload): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The frame number of a `Page.screencastFrame` or of its acknowledgement, if it has one. */
function frameNumber(params: CdpPayload): number | null {
  const parsed = screencastFrameParamsSchema.safeParse(params);
  return parsed.success ? parsed.data.sessionId : null;
}

/** `Viewer` is what the relay keys a client's screencast on (a page WebSocket, a flat session). */
class TabScreencast<Viewer> {
  /** Each client's settings, in the order they started (the last one runs). */
  private readonly viewers = new Map<Viewer, CdpPayload>();
  /** The settings the tab's real screencast runs with, or null when it is stopped. */
  private running: CdpPayload | null = null;
  /** Frames sent to the clients that Chromium still waits an acknowledgement for. */
  private readonly unacked = new Set<number>();
  /** Changes to the real screencast, one at a time: a stop and a start never interleave. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly send: SendCommand) {}

  /** Whether `viewer` has a screencast, and so receives the tab's frames. */
  watches(viewer: Viewer): boolean {
    return this.viewers.has(viewer);
  }

  /** Answer a screencast command of `viewer` (see `isScreencastCommand`). */
  handle(viewer: Viewer, method: string, params: CdpPayload): Promise<CdpPayload> {
    if (method === START) return this.start(viewer, params);
    if (method === STOP) return this.stop(viewer);
    return this.ack(viewer, params);
  }

  /** Note a frame Chromium sent, before the clients get it. */
  onFrame(params: CdpPayload): void {
    const frame = frameNumber(params);
    if (frame !== null) this.unacked.add(frame);
  }

  /** `viewer` is gone (its WebSocket closed, its session detached): end its screencast. */
  remove(viewer: Viewer): void {
    if (!this.viewers.delete(viewer)) return;
    void this.reconcile().catch(() => {});
  }

  private async start(viewer: Viewer, params: CdpPayload): Promise<CdpPayload> {
    if (this.viewers.has(viewer)) throw new Error(SCREENCAST_ALREADY_ACTIVE);
    this.viewers.set(viewer, params);
    try {
      await this.reconcile();
    } catch (error) {
      // Give the other clients back the screencast this start replaced.
      this.viewers.delete(viewer);
      void this.reconcile().catch(() => {});
      throw error;
    }
    return {};
  }

  private async stop(viewer: Viewer): Promise<CdpPayload> {
    if (this.viewers.delete(viewer)) await this.reconcile();
    return {};
  }

  private async ack(viewer: Viewer, params: CdpPayload): Promise<CdpPayload> {
    const frame = frameNumber(params);
    // Chromium counts one acknowledgement per frame: only the first client's
    // reaches it, the others are answered here.
    if (!this.viewers.has(viewer) || frame === null || !this.unacked.delete(frame)) {
      return {};
    }
    return this.send(ACK, params);
  }

  /** Bring the real screencast to what the clients want now. */
  private reconcile(): Promise<void> {
    const next = this.queue.then(async () => {
      const wanted = [...this.viewers.values()].at(-1) ?? null;
      if (wanted === null) {
        if (this.running === null) return;
        this.running = null;
        this.unacked.clear();
        await this.send(STOP, {});
        return;
      }
      if (this.running !== null && sameSettings(this.running, wanted)) return;
      // Stopping a stopped screencast succeeds, so a screencast some other
      // CDP user left running is taken over instead of refusing to start.
      this.running = null;
      this.unacked.clear();
      await this.send(STOP, {});
      await this.send(START, wanted);
      this.running = wanted;
    });
    this.queue = next.catch(() => {});
    return next;
  }
}

/** The screencast of each tab of the relay, and how its clients' messages reach it. */
export class TabScreencasts<Viewer> {
  private readonly byTab = new WeakMap<RelayTab, TabScreencast<Viewer>>();

  of(tab: RelayTab): TabScreencast<Viewer> {
    let screencast = this.byTab.get(tab);
    if (!screencast) {
      screencast = new TabScreencast((method, params) => tab.cdp.sendCommand(method, params));
      this.byTab.set(tab, screencast);
    }
    return screencast;
  }

  /** A client's command to a tab: the root session's screencast is the client's own. */
  send(
    tab: RelayTab,
    viewer: Viewer,
    method: string,
    params: CdpPayload,
    childSessionId: string | undefined,
  ): Promise<CdpPayload> {
    if (!childSessionId && isScreencastCommand(method)) {
      return this.of(tab).handle(viewer, method, params);
    }
    return tab.cdp.sendCommand(method, params, childSessionId);
  }

  /** Note an event of a tab before the relay hands it to the clients. */
  noteEvent(tab: RelayTab, method: string, params: CdpPayload, childSessionId: string): void {
    if (!childSessionId && method === FRAME) this.of(tab).onFrame(params);
  }

  /** Whether a client gets a tab's event: a root screencast event only while its screencast runs. */
  receives(tab: RelayTab, viewer: Viewer, method: string, childSessionId: string): boolean {
    return !!childSessionId || !isScreencastEvent(method) || this.of(tab).watches(viewer);
  }
}
