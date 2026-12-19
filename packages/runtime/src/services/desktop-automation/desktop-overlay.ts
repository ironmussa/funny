/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: agent-desktop CLI
 *
 * The agent-desktop session of each user, and the cursor overlay it draws on
 * the user's real screen: the agent's cursor, a ripple and an outline on the
 * element it acts on, and a label saying what it does. The overlay is
 * presentation only: it sends no input, takes no focus and does not move the
 * user's pointer.
 *
 * One session per user, created on the first desktop call and ended when the
 * runner shuts down. Every call of the user's tools runs in it (snapshots and
 * refs belong to their session), whether or not the overlay is shown, so
 * turning the overlay on or off never invalidates a ref.
 *
 * Before an action that changes the screen, `showIntent` sets the label and
 * shows the cursor; after `HIDE_AFTER_MS` without desktop calls the overlay is
 * hidden (`cursor-overlay disable`, which stops the renderer and keeps the
 * session). Where agent-desktop cannot draw it (Wayland, or an npm binary on
 * Windows not named `agent-desktop.exe`: see desktop-cli.ts) the first attempt
 * fails or reports `rendered: false`, and the user's overlay stays off until
 * the runner restarts. Nothing here ever fails a tool: every error is logged
 * and swallowed.
 */

import { okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { runDesktop } from './desktop-cli.js';

const NS = 'desktop-overlay';
/** Hide the cursor this long after the agent's last desktop call. */
const HIDE_AFTER_MS = 30_000;

const sessionStartSchema = z.object({ session_id: z.string().min(1) }).passthrough();
const overlaySchema = z.object({ rendered: z.boolean().optional() }).passthrough();

/** The CLI runner the overlays use (`runDesktop`; a fake in tests). */
export type OverlayCli = typeof runDesktop;

interface UserOverlay {
  /** The user's session id; null when agent-desktop could not start one. */
  session: Promise<string | null>;
  /** The cursor is on screen. */
  shown: boolean;
  /** agent-desktop cannot draw the overlay here: never ask again. */
  unsupported: boolean;
  hideTimer?: ReturnType<typeof setTimeout>;
  /** Overlay commands run one at a time, in order. */
  queue: Promise<void>;
}

export interface DesktopOverlays {
  /** The user's agent-desktop session id (started on first use), or null. */
  sessionOf(userId: string): ResultAsync<string | null, never>;
  /**
   * Show the agent's cursor with `label` (what it is about to do) before an
   * action. Resolves once the overlay updated, so the label is on screen when
   * the action runs; never fails.
   */
  showIntent(userId: string, label: string): ResultAsync<void, never>;
  /** The agent is still at work (a read): keep a shown cursor up a while longer. */
  keep(userId: string): void;
  /** Take the user's cursor off the screen; the session and its refs stay. */
  hide(userId: string): Promise<void>;
  /** End every user's session (runner shutdown): the overlays leave the screen. */
  endAll(): Promise<void>;
  /** Forget every user without calling the CLI (tests). */
  reset(): void;
}

export function createDesktopOverlays(
  cli: OverlayCli,
  hideAfterMs: number = HIDE_AFTER_MS,
): DesktopOverlays {
  const users = new Map<string, UserOverlay>();

  function startSession(userId: string): Promise<string | null> {
    return cli(
      ['session', 'start', '--name', `funny-${userId.slice(0, 32)}`, '--no-trace'],
      sessionStartSchema,
    ).match(
      (d) => d.session_id,
      (error) => {
        // Without a session the tools run in the CLI's default namespace, as before.
        log.warn('Could not start an agent-desktop session; no cursor overlay', {
          namespace: NS,
          userId,
          code: error.code,
          error: error.message.slice(0, 300),
        });
        return null;
      },
    );
  }

  function overlayOf(userId: string): UserOverlay {
    let o = users.get(userId);
    if (!o) {
      o = {
        session: startSession(userId),
        shown: false,
        unsupported: false,
        queue: Promise.resolve(),
      };
      users.set(userId, o);
    }
    return o;
  }

  /** Run `task` after the user's earlier overlay commands. */
  function enqueue(o: UserOverlay, task: () => Promise<void>): Promise<void> {
    o.queue = o.queue.then(task, task);
    return o.queue;
  }

  function scheduleHide(userId: string, o: UserOverlay): void {
    if (o.hideTimer) clearTimeout(o.hideTimer);
    o.hideTimer = setTimeout(() => void hide(userId), hideAfterMs);
    o.hideTimer.unref?.();
  }

  function markUnsupported(o: UserOverlay, userId: string, reason: string): void {
    o.unsupported = true;
    if (o.hideTimer) clearTimeout(o.hideTimer);
    o.hideTimer = undefined;
    log.info('Cursor overlay unavailable; off for this user until the runner restarts', {
      namespace: NS,
      userId,
      platform: process.platform,
      reason: reason.slice(0, 300),
    });
  }

  function showIntent(userId: string, label: string): ResultAsync<void, never> {
    const o = overlayOf(userId);
    if (o.unsupported) return okAsync(undefined);
    scheduleHide(userId, o);
    const task = async () => {
      const session = await o.session;
      if (!session || o.unsupported) return;
      const result = await cli(
        ['cursor-overlay', 'enable', '--label', label.slice(0, 120)],
        overlaySchema,
        { session, timeoutMs: 10_000 },
      );
      if (result.isErr()) return markUnsupported(o, userId, result.error.message);
      if (result.value.rendered === false) return markUnsupported(o, userId, 'rendered: false');
      if (!o.shown) metric('desktop_overlay.shown', 1, { unit: '1', type: 'sum' });
      o.shown = true;
    };
    return ResultAsync.fromSafePromise(enqueue(o, task));
  }

  function keep(userId: string): void {
    const o = users.get(userId);
    if (o?.shown) scheduleHide(userId, o);
  }

  function hide(userId: string): Promise<void> {
    const o = users.get(userId);
    if (!o) return Promise.resolve();
    if (o.hideTimer) clearTimeout(o.hideTimer);
    o.hideTimer = undefined;
    return enqueue(o, async () => {
      if (!o.shown) return;
      o.shown = false;
      const session = await o.session;
      if (!session) return;
      const result = await cli(['cursor-overlay', 'disable'], overlaySchema, {
        session,
        timeoutMs: 10_000,
      });
      if (result.isErr()) {
        log.warn('Could not hide the cursor overlay', {
          namespace: NS,
          userId,
          code: result.error.code,
        });
      }
    });
  }

  async function endAll(): Promise<void> {
    const all = [...users.entries()];
    users.clear();
    await Promise.all(
      all.map(async ([userId, o]) => {
        if (o.hideTimer) clearTimeout(o.hideTimer);
        await o.queue;
        const session = await o.session;
        if (!session) return;
        const result = await cli(['session', 'end'], z.unknown(), { session, timeoutMs: 5_000 });
        if (result.isErr()) {
          log.warn('Could not end the agent-desktop session', {
            namespace: NS,
            userId,
            code: result.error.code,
          });
        }
      }),
    );
  }

  function reset(): void {
    for (const o of users.values()) if (o.hideTimer) clearTimeout(o.hideTimer);
    users.clear();
  }

  return {
    sessionOf: (userId) => ResultAsync.fromSafePromise(overlayOf(userId).session),
    showIntent,
    keep,
    hide,
    endAll,
    reset,
  };
}

/** The runner's overlays, over the real CLI. */
export const desktopOverlays = createDesktopOverlays(runDesktop);
