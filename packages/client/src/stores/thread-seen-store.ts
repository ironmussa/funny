/**
 * What the user last saw of each thread, on this device, and what was written
 * while they were not looking: the "New" line of the conversation.
 *
 * Not the unread marker (`thread-read-store`): that one moves when a thread is
 * opened or its run ends, so it does not say how far the user got in a turn
 * they left halfway.
 */
import { create } from 'zustand';

import { seenMarkOf, unseenItemIds, type SeenMark, type SeenMessage } from '@/lib/unseen-messages';
import { clientComposition } from '@/platform/client-composition';

const STORAGE_KEY = 'funny:thread-seen';
const MAX_STORED_MARKS = 200;

/** A shorter time in another tab or window is not an absence. */
export const MIN_PAGE_ABSENCE_MS = 30_000;
/** A thread on screen for less was passed by, not looked at. */
export const MIN_LOOK_MS = 1_000;

type StoredMarks = Record<string, SeenMark>;

function isStoredMarks(value: unknown): value is StoredMarks {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read from storage each time: other tabs write it too, and it is asked for once per visit. */
function readMarks(): StoredMarks {
  try {
    const parsed: unknown = JSON.parse(
      clientComposition.platform.storage.read(STORAGE_KEY) ?? '{}',
    );
    return isStoredMarks(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function loadSeenMark(threadId: string): SeenMark | null {
  const mark = readMarks()[threadId];
  return mark?.messageId && mark.at ? mark : null;
}

export function saveSeenMark(threadId: string, mark: SeenMark): void {
  const { [threadId]: _, ...others } = readMarks();
  // Insertion order is recency order: the ones not visited for longest go first.
  const kept = Object.entries(others).slice(-(MAX_STORED_MARKS - 1));
  clientComposition.platform.storage.write(
    STORAGE_KEY,
    JSON.stringify({ ...Object.fromEntries(kept), [threadId]: mark }),
  );
}

interface UnseenState {
  /**
   * What was unseen when the user came back to a thread on screen, by the ids of
   * its texts and tool calls. No entry: nothing was. Empty: the user answered.
   */
  byThread: Record<string, readonly string[]>;
}

const useUnseenStore = create<UnseenState>(() => ({ byThread: {} }));

function setUnseen(threadId: string, ids: readonly string[]): void {
  useUnseenStore.setState((s) => ({ byThread: { ...s.byThread, [threadId]: ids } }));
}

function clearUnseen(threadId: string): void {
  useUnseenStore.setState((s) => {
    if (!(threadId in s.byThread)) return s;
    const { [threadId]: _, ...byThread } = s.byThread;
    return { byThread };
  });
}

export function useUnseenItemIds(threadId: string): readonly string[] | undefined {
  return useUnseenStore((s) => s.byThread[threadId]);
}

/** The user sent a message: they have caught up, and the line goes until the next visit. */
export function dismissUnseen(threadId: string): void {
  setUnseen(threadId, []);
}

/** The loaded messages of a conversation. */
export interface SeenWindow {
  messages: readonly SeenMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
}

export interface ThreadSight {
  /** The loaded messages changed. */
  update: (window: SeenWindow) => void;
  /** Whether the conversation is in view in the page, and the page itself is shown. */
  look: (at: { inView: boolean; pageShown: boolean }) => void;
  /** The conversation is gone. */
  dispose: () => void;
}

/**
 * Follows one mounted conversation on and off the screen: records where it ended
 * when it leaves, and finds what is new when it comes back.
 */
export function createThreadSight(
  threadId: string,
  loaded: SeenWindow,
  now: () => number = Date.now,
): ThreadSight {
  let current = loaded;
  /** Since when it is on screen; null while it is not. */
  let since: number | null = null;
  /** Set while it is away only because the page is hidden: the visit it may go on with. */
  let paused: { at: number; since: number } | null = null;
  let mark: SeenMark | null = null;
  /** The end of the conversation, as last seen on screen in this visit. */
  let newest: SeenMark | null = null;
  let compared = false;

  const noteSeen = () => {
    // A window that ends before the thread does says nothing about its end.
    if (!current.hasNewer) newest = seenMarkOf(current.messages) ?? newest;
  };

  const findUnseen = (arrivedAt: number) => {
    if (!mark || !current.messages.length || threadId in useUnseenStore.getState().byThread) return;
    const until = compared ? new Date(arrivedAt).toISOString() : undefined;
    const ids = unseenItemIds(current.messages, mark, { hasOlder: current.hasOlder, until });
    compared = true;
    if (ids?.length) setUnseen(threadId, ids);
  };

  const arrive = () => {
    const at = now();
    since = at;
    mark = loadSeenMark(threadId);
    newest = null;
    compared = false;
    clearUnseen(threadId);
    findUnseen(at);
    noteSeen();
  };

  const leave = () => {
    if (since === null) return;
    if (newest && now() - since >= MIN_LOOK_MS) saveSeenMark(threadId, newest);
    since = null;
  };

  const comeBack = () => {
    if (since !== null) return;
    if (paused && now() - paused.at < MIN_PAGE_ABSENCE_MS) {
      since = paused.since;
      noteSeen();
    } else {
      arrive();
    }
    paused = null;
  };

  return {
    update(next) {
      current = next;
      if (since === null) return;
      findUnseen(since);
      noteSeen();
    },
    look({ inView, pageShown }) {
      if (inView && pageShown) {
        comeBack();
        return;
      }
      if (inView && since !== null) paused = { at: now(), since };
      if (!inView) paused = null;
      leave();
    },
    dispose() {
      leave();
      clearUnseen(threadId);
    },
  };
}
