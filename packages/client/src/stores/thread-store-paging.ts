/**
 * Message pagination for the thread store: loading older / newer pages of the
 * active thread and paging back until a given message is loaded.
 */
import { sleep as effectSleep } from '@funny/shared/async';

import { api } from '@/lib/api';
import { THREAD_MESSAGE_PAGE_SIZE } from '@/lib/thread-message-page';

import { clearSkippedLiveMessages, skippedLiveMessageCount } from './thread-live-skips';
import * as mutations from './thread-mutations';
import type { ThreadState } from './thread-state';
import { getUrlThreadId } from './thread-store-internals';
import {
  appendNewerMessages,
  prependOlderMessages,
  trimWindowHead,
  trimWindowTail,
} from './thread-store-messages';
import type { ThreadWithMessages } from './thread-types';
import type { Get, Set } from './thread-ws-handlers/shared';

/**
 * Imperative: resolve the active thread from the map, anchored to the URL
 * (route-driven). Falls back to `selectedThreadId` when there's no thread route
 * (e.g. tests with no router, or transient states). Reading the URL here keeps
 * WS refresh paths (`refreshActiveThread`) targeting the thread the user is
 * actually viewing even if `selectedThreadId` momentarily diverges.
 */
export function getActiveThread(state: ThreadState): ThreadWithMessages | null {
  const id = getUrlThreadId() ?? state.selectedThreadId;
  return id ? (state.threadDataById[id] ?? null) : null;
}

/** The thread a paging action works on: the one named, else the active one. */
function pagedThread(state: ThreadState, threadId?: string): ThreadWithMessages | null {
  if (threadId) return state.threadDataById[threadId] ?? null;
  return getActiveThread(state);
}

function setLoadingMore(set: Set, threadId: string, loadingMore: boolean): void {
  set((state) =>
    mutations.applyThreadDataPatch(state, threadId, (t) => ({
      ...t,
      loadingMore,
    })),
  );
}

/** Fetch one page older than the thread's first loaded message and prepend it.
 *  Resolves false when the thread was evicted meanwhile or the fetch failed. */
/**
 * Fetch the page of messages before `before`, flagging the thread as loading.
 * Null when the request failed (the flag is cleared) or the thread was evicted
 * while it ran (the user switched away).
 */
async function requestOlderPage(
  get: Get,
  set: Set,
  threadId: string,
  before: string,
  pageSize: number,
) {
  setLoadingMore(set, threadId, true);
  const result = await api.getThreadMessages(threadId, before, pageSize);
  if (!get().threadDataById[threadId]) return null;
  if (result.isErr()) {
    setLoadingMore(set, threadId, false);
    return null;
  }
  return result.value;
}

type OlderPage = NonNullable<Awaited<ReturnType<typeof requestOlderPage>>>;

/** Prepend a fetched older page to the loaded thread and clear its loading
 *  flag; `windowFields` adds the window bookkeeping the caller tracks. */
function prependPage(
  set: Set,
  threadId: string,
  page: OlderPage,
  windowFields: (t: ThreadWithMessages, added: number) => Partial<ThreadWithMessages>,
): void {
  set((state) =>
    mutations.applyThreadDataPatch(state, threadId, (t) => {
      const merged = prependOlderMessages(t, page.messages, page.leadingUserMessage);
      const fields = windowFields(t, merged.added);
      // The window grew at its oldest end: drop its newest end past the cap.
      const trimmed = trimWindowTail(
        { hasMoreAfter: fields.hasMoreAfter ?? t.hasMoreAfter },
        merged.messages,
      );
      return {
        ...t,
        hasMore: page.hasMore,
        ...fields,
        messages: trimmed.messages,
        hasMoreAfter: trimmed.hasMoreAfter,
        leadingUserMessage: merged.leadingUserMessage,
        loadingMore: false,
      };
    }),
  );
}

async function fetchOlderPage(
  get: Get,
  set: Set,
  threadId: string,
  before: string,
  pageSize: number,
): Promise<boolean> {
  const page = await requestOlderPage(get, set, threadId, before, pageSize);
  if (!page) return false;

  prependPage(set, threadId, page, (t, added) => ({
    hasMoreAfter: page.hasMoreAfter ?? t.hasMoreAfter,
    totalMessages: page.total ?? t.totalMessages,
    windowStart: page.windowStart ?? Math.max(0, (t.windowStart ?? 0) - added),
  }));
  return true;
}

/** One step of `loadMessagesUntil`: true / false ends the loop with that
 *  answer, null continues it. */
type UntilStep = boolean | null;

async function stepMessagesUntil(
  get: Get,
  set: Set,
  threadId: string,
  messageId: string,
  pageSize: number,
): Promise<UntilStep> {
  const entry = get().threadDataById[threadId];
  if (entry.messages.some((m) => m.id === messageId)) return true;
  if (!entry.hasMore || entry.messages.length === 0) return false;
  if (entry.loadingMore) {
    // A scroll-triggered page load is in flight — wait and re-check.
    await effectSleep(100);
    return null;
  }

  const oldestMessage = entry.messages[0];
  const page = await requestOlderPage(get, set, threadId, oldestMessage.timestamp, pageSize);
  if (!page) return false;

  prependPage(set, threadId, page, () => ({}));
  return null;
}

export function createPagingActions(
  set: Set,
  get: Get,
): Pick<
  ThreadState,
  'loadOlderMessages' | 'loadNewerMessages' | 'jumpToLatestMessages' | 'loadMessagesUntil'
> {
  return {
    loadOlderMessages: async (threadId) => {
      const active = pagedThread(get(), threadId);
      if (!active || !active.hasMore || active.loadingMore) return;

      const oldestMessage = active.messages[0];
      if (!oldestMessage) return;
      await fetchOlderPage(get, set, active.id, oldestMessage.timestamp, THREAD_MESSAGE_PAGE_SIZE);
    },

    loadNewerMessages: async (requestedThreadId) => {
      const active = pagedThread(get(), requestedThreadId);
      if (!active || !active.hasMoreAfter || active.loadingMore) return;

      const newestMessage = active.messages.at(-1);
      if (!newestMessage) return;
      const threadId = active.id;
      const skippedBefore = skippedLiveMessageCount(threadId);

      setLoadingMore(set, threadId, true);
      const result = await api.getThreadMessages(
        threadId,
        newestMessage.timestamp,
        THREAD_MESSAGE_PAGE_SIZE,
        'after',
      );

      if (!get().threadDataById[threadId]) return;

      if (result.isErr()) {
        setLoadingMore(set, threadId, false);
        return;
      }

      const { messages: newerMessages, total } = result.value;
      // A live message skipped while the page was in flight may be newer than it.
      const skippedDuringFetch = skippedLiveMessageCount(threadId) !== skippedBefore;
      const hasMoreAfter = (result.value.hasMoreAfter ?? false) || skippedDuringFetch;
      if (!hasMoreAfter) clearSkippedLiveMessages(threadId);
      set((state) =>
        mutations.applyThreadDataPatch(state, threadId, (t) => {
          const merged = appendNewerMessages(t, newerMessages);
          // The window grew at its newest end: drop its oldest end past the cap.
          const trimmed = trimWindowHead(
            {
              hasMore: result.value.hasMore ?? t.hasMore,
              windowStart: result.value.windowStart ?? t.windowStart,
              leadingUserMessage: t.leadingUserMessage,
            },
            merged.messages,
          );
          return {
            ...t,
            ...trimmed,
            lastUserMessage: merged.lastUserMessage,
            hasMoreAfter,
            totalMessages: total ?? t.totalMessages,
            loadingMore: false,
          };
        }),
      );
    },

    jumpToLatestMessages: async (requestedThreadId) => {
      const active = pagedThread(get(), requestedThreadId);
      if (!active || !active.hasMoreAfter || active.loadingMore) return;

      const threadId = active.id;
      const skippedBefore = skippedLiveMessageCount(threadId);
      setLoadingMore(set, threadId, true);
      const result = await api.getThread(threadId, THREAD_MESSAGE_PAGE_SIZE);

      if (!get().threadDataById[threadId]) return;

      if (result.isErr()) {
        setLoadingMore(set, threadId, false);
        return;
      }

      const latest = result.value;
      // A live message skipped while the jump was in flight may be newer than it.
      const skippedDuringFetch = skippedLiveMessageCount(threadId) !== skippedBefore;
      const hasMoreAfter = (latest.hasMoreAfter ?? false) || skippedDuringFetch;
      if (!hasMoreAfter) clearSkippedLiveMessages(threadId);
      set((state) =>
        mutations.applyThreadDataPatch(state, threadId, (t) => ({
          ...t,
          messages: latest.messages,
          hasMore: latest.hasMore ?? false,
          hasMoreAfter,
          totalMessages: latest.total ?? latest.messages.length,
          windowStart: latest.windowStart ?? 0,
          leadingUserMessage: latest.leadingUserMessage ?? t.leadingUserMessage,
          lastUserMessage: latest.lastUserMessage ?? t.lastUserMessage,
          loadingMore: false,
        })),
      );
    },

    loadMessagesUntil: async (threadId, messageId) => {
      // Safety valve: bounded pages per navigation. Already-loaded pages stay
      // in the store, so a retry continues from where this attempt stopped.
      const MAX_PAGES = 40;
      const PAGE_SIZE = 100;
      let sawEntry = false;
      for (let page = 0; page < MAX_PAGES; page++) {
        if (!get().threadDataById[threadId]) {
          // Evicted mid-loop → abort. Not hydrated yet (navigation just landed
          // on the thread) → wait for the initial load instead of giving up.
          if (sawEntry) return false;
          await effectSleep(150);
          continue;
        }
        sawEntry = true;
        const step = await stepMessagesUntil(get, set, threadId, messageId, PAGE_SIZE);
        if (step !== null) return step;
      }
      return get().threadDataById[threadId]?.messages.some((m) => m.id === messageId) ?? false;
    },
  };
}
