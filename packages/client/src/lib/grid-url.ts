/**
 * The grid's selected thread in its URL (`/threads?thread=<id>`), so the
 * address of the grid names the column the user is on and can be copied.
 * It is a query parameter, not a path: a thread in the path
 * (`/projects/<p>/threads/<id>`) opens the single thread view.
 */

/** The query parameter the grid carries its selected thread in. */
export const GRID_THREAD_PARAM = 'thread';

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

/** Sentinel for "nothing synced yet" (the grid just mounted). */
export const NOT_SYNCED = Symbol('grid-url-not-synced');

interface SyncInput {
  /** The grid's selected thread. */
  selected: string | null;
  /** The thread the URL names. */
  inUrl: string | null;
  /** The value the selection and the URL last agreed on. */
  lastSynced: string | null | typeof NOT_SYNCED;
}

export type GridUrlSync =
  | { kind: 'none' }
  /** The URL changed (a pasted link, back / forward): show its thread in the grid. */
  | { kind: 'open'; threadId: string }
  /** The selection changed: write it to the URL. */
  | { kind: 'write'; threadId: string | null };

/**
 * Which side wins when the selection and the URL disagree: the one that
 * changed since they last agreed. A URL that stops naming a thread (the view
 * switcher's `/threads`) does not clear the selection: the URL is rewritten.
 */
export function decideGridUrlSync({ selected, inUrl, lastSynced }: SyncInput): GridUrlSync {
  if (selected === inUrl) return { kind: 'none' };
  if (inUrl && inUrl !== lastSynced) return { kind: 'open', threadId: inUrl };
  return { kind: 'write', threadId: selected };
}
