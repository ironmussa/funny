/**
 * The grid's selected thread in its URL (`/threads?thread=<id>`), so the
 * address of the grid names the column the user is on and can be copied.
 * It is a query parameter, not a path: a thread in the path
 * (`/projects/<p>/threads/<id>`) opens the single thread view.
 */

/** The query parameter the grid carries its selected thread in. */
const GRID_THREAD_PARAM = 'thread';

/** The thread the grid's URL names, or null. */
export function gridThreadOf(search: string): string | null {
  return new URLSearchParams(search).get(GRID_THREAD_PARAM) || null;
}

/** `search` naming `threadId` as the grid's selected thread (none: without the parameter). */
export function withGridThread(search: string, threadId: string | null): string {
  const params = new URLSearchParams(search);
  if (threadId) params.set(GRID_THREAD_PARAM, threadId);
  else params.delete(GRID_THREAD_PARAM);
  const next = params.toString();
  return next ? `?${next}` : '';
}

/**
 * The grid's address with `threadId` selected (`/threads?thread=<id>`), for
 * links that must open a thread in the grid, never in the single thread view
 * (a notification's click).
 */
export function gridThreadPath(threadId: string): string {
  return `/threads${withGridThread('', threadId)}`;
}

/** Sentinel for "nothing synced yet" (the grid just mounted). */
export const NOT_SYNCED = Symbol('grid-url-not-synced');

/** Sentinel for "no URL write of the grid is on its way". */
export const NO_PENDING_WRITE = Symbol('grid-url-no-pending-write');

interface SyncInput {
  /** The grid's selected thread. */
  selected: string | null;
  /** The thread the URL names. */
  inUrl: string | null;
  /** The value the selection and the URL last agreed on. */
  lastSynced: string | null | typeof NOT_SYNCED;
  /**
   * The thread the grid last wrote to the URL, until the URL shows it. The
   * router applies a navigation later than the selection changes, so until
   * then the URL still names the old thread.
   */
  pendingWrite?: string | null | typeof NO_PENDING_WRITE;
}

export type GridUrlSync =
  | { kind: 'none' }
  /** The grid's own URL write has not landed yet: decide nothing. */
  | { kind: 'wait' }
  /** The URL changed (a pasted link, back / forward): show its thread in the grid. */
  | { kind: 'open'; threadId: string }
  /** The selection changed: write it to the URL. */
  | { kind: 'write'; threadId: string | null };

/**
 * Which side wins when the selection and the URL disagree: the one that
 * changed since they last agreed. A URL that stops naming a thread (the view
 * switcher's `/threads`) does not clear the selection: the URL is rewritten.
 *
 * The grid's own write is never read back as a link: while it is on its way
 * nothing is decided, and once the URL shows it, it counts as agreed. Without
 * this, closing a column (whose pointer-down selected it and wrote it to the
 * URL) reopened the closed thread in the first cell when that write landed.
 */
export function decideGridUrlSync({
  selected,
  inUrl,
  lastSynced,
  pendingWrite = NO_PENDING_WRITE,
}: SyncInput): GridUrlSync {
  let agreed = lastSynced;
  if (pendingWrite !== NO_PENDING_WRITE) {
    if (inUrl !== pendingWrite) return { kind: 'wait' };
    agreed = pendingWrite;
  }
  if (selected === inUrl) return { kind: 'none' };
  if (inUrl && inUrl !== agreed) return { kind: 'open', threadId: inUrl };
  return { kind: 'write', threadId: selected };
}
