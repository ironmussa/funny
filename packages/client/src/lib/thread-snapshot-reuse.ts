/**
 * Reopening a thread without downloading it again.
 *
 * `threads.get` answers with the thread and its last 200 messages, about
 * 600 KB on a long thread, and the client asked for it on every open: a day of
 * telemetry showed one thread loaded 129 times, 836 MB in all. Most of those
 * opens were of a thread that had not changed since it was last loaded.
 *
 * The last snapshots fetched (at most `RETAINED_SNAPSHOTS`) are kept here. A
 * reopen first asks for the thread with one message (a few KB) and reuses the
 * kept messages when nothing they hold can have changed: the thread has as many
 * messages, ends with the same message, that message is the same (an edited one
 * moves to the end), and no tool call was added or answered (`toolCallMark`).
 * That holds while the agent runs too: a long step used to download the whole
 * thread at every focus of the tab. A server that sends no mark is trusted only
 * for a thread that was and still is settled. Every other field comes from the probe, so status,
 * title, cost, queue and pending approval are always current.
 *
 * A thread that changed since it settled is brought up to date with one page of
 * its newest messages (`updatePlan`, `joinMessages`): from a few messages before
 * the kept end, or from the first tool call that had no output, whichever is
 * earlier. The page is joined only when the message counts line up exactly, so
 * a rewind, or a message slipped in earlier, is noticed. The agent of a snapshot
 * kept while the thread ran could still add a tool call to an older message, or
 * answer one there: it is extended only when the result has as many tool calls,
 * and as many answered, as the server counts (`toolCallMark`). Whatever cannot be
 * confirmed loads the thread in full, and `thread.load.fetch` says why (`reason`).
 */
import type { Message, ThreadStatus, ThreadWithMessages, ToolCall } from '@funny/shared';
import type { Result } from 'neverthrow';

import { api } from '@/lib/api';
import { metric } from '@/lib/telemetry';
import { THREAD_MESSAGE_PAGE_SIZE } from '@/lib/thread-message-page';
import { loadThreadScrollFetchOptions } from '@/lib/thread-scroll-position';
import { loadSeenMark } from '@/stores/thread-seen-store';

type ThreadDetail =
  Awaited<ReturnType<typeof api.getThread>> extends Result<infer T, unknown> ? T : never;

/** Who loads the thread: the data actor (open, hover prefetch), a grid column, or a tab-focus refresh. */
export type ThreadLoadSource = 'data-actor' | 'live' | 'focus';

type ThreadMessage = ThreadWithMessages['messages'][number];
type MessagesPage =
  Awaited<ReturnType<typeof api.getThreadMessages>> extends Result<infer T, unknown> ? T : never;

/** About 600 KB of JSON each at most: a working set of threads, some 10 MB. */
export const RETAINED_SNAPSHOTS = 16;

/** Kept messages at the end that an update reads again. */
const UPDATE_OVERLAP = 10;

/** Statuses whose messages and tool calls no longer change without a new message. */
const SETTLED_STATUSES: ReadonlySet<ThreadStatus> = new Set([
  'idle',
  'completed',
  'failed',
  'stopped',
  'interrupted',
]);

/** Insertion order is recency order: `retain` re-inserts. */
const retained = new Map<string, ThreadDetail>();

/** Remember a full thread snapshot so a later reopen or focus check can probe before redownloading. */
export function retainThreadSnapshot(threadId: string, thread: ThreadDetail): void {
  retained.delete(threadId);
  retained.set(threadId, thread);
  while (retained.size > RETAINED_SNAPSHOTS) {
    const oldest = retained.keys().next().value;
    if (oldest === undefined) break;
    retained.delete(oldest);
  }
}

/** Forget a thread's kept snapshot (deleted, archived, share revoked). */
export function forgetThreadSnapshot(threadId: string): void {
  retained.delete(threadId);
}

/** Test hook. */
export function resetThreadSnapshots(): void {
  retained.clear();
}

function toolCallsKey(toolCalls: ToolCall[] | undefined): string {
  return (toolCalls ?? [])
    .map((tc) => `${tc.id}:${tc.outputLength ?? tc.output?.length ?? -1}`)
    .join(',');
}

function sameMessage(a: ThreadMessage, b: ThreadMessage): boolean {
  return (
    a.id === b.id &&
    a.timestamp === b.timestamp &&
    a.content === b.content &&
    toolCallsKey(a.toolCalls) === toolCallsKey(b.toolCalls)
  );
}

/** Whether the kept window reaches the newest message and holds the scroll anchor. */
function coversOpenPosition(kept: ThreadWithMessages, anchorId: string | undefined): boolean {
  // The server would centre its window on the anchor.
  return !kept.hasMoreAfter && (!anchorId || kept.messages.some((m) => m.id === anchorId));
}

/** Whether no tool call of the kept messages can have been added or answered since. */
function sameToolCalls(kept: ThreadWithMessages, probe: ThreadWithMessages): boolean {
  if (kept.toolCallMark !== undefined && probe.toolCallMark !== undefined) {
    return kept.toolCallMark === probe.toolCallMark;
  }
  return SETTLED_STATUSES.has(kept.status) && SETTLED_STATUSES.has(probe.status);
}

/**
 * Whether `kept`'s messages are still those the server would answer with,
 * judged from `probe` (the same thread fetched with one message).
 */
export function canReuseMessages(
  kept: ThreadWithMessages,
  probe: ThreadWithMessages,
  anchorId: string | undefined,
): boolean {
  if (!sameToolCalls(kept, probe)) return false;
  if (!coversOpenPosition(kept, anchorId)) return false;
  if (kept.total === undefined || kept.total !== probe.total) return false;
  const keptLast = kept.messages.at(-1);
  const probeLast = probe.messages.at(-1);
  return !!keptLast && !!probeLast && sameMessage(keptLast, probeLast);
}

function hasUnansweredToolCall(message: ThreadMessage): boolean {
  return (message.toolCalls ?? []).some((tc) => tc.output == null);
}

/** Why a thread was downloaded in full (the `reason` of `thread.load.fetch`). */
type FullLoadReason =
  /** No snapshot was kept. */
  | 'not-kept'
  /** Kept while the thread ran, and the server sent no mark to check it against. */
  | 'no-mark'
  /** The kept window misses the newest message or the scroll anchor. */
  | 'window'
  /** No kept message could stay: the thread is short, or a call at its start has no output. */
  | 'none-kept'
  /** More than a page of messages would have to be read. */
  | 'too-many'
  /** The page of newer messages could not be read. */
  | 'page-failed'
  /** The page does not continue the kept messages (a rewind, an edited message). */
  | 'not-joined'
  /** A tool call was added or answered under an older message. */
  | 'tool-calls'
  /** The last message the user saw is not in the updated window. */
  | 'seen-mark';

type Updated = { thread: ThreadDetail } | { reason: FullLoadReason };

/**
 * How many of `kept`'s messages can stay when the thread changed (the messages
 * after them are read again), or why the thread must be loaded in full.
 */
function updatePlan(
  kept: ThreadWithMessages,
  probe: ThreadWithMessages,
  anchorId: string | undefined,
): { keep: number } | { reason: FullLoadReason } {
  if (!SETTLED_STATUSES.has(kept.status) && probe.toolCallMark === undefined) {
    return { reason: 'no-mark' };
  }
  if (!coversOpenPosition(kept, anchorId)) return { reason: 'window' };
  if (kept.windowStart === undefined || probe.total === undefined) return { reason: 'window' };
  const unanswered = kept.messages.findIndex(hasUnansweredToolCall);
  const overlapStart = kept.messages.length - UPDATE_OVERLAP;
  const keep = unanswered === -1 ? overlapStart : Math.min(unanswered, overlapStart);
  if (keep < 1) return { reason: 'none-kept' };
  const toRead = probe.total - kept.windowStart - keep;
  if (toRead > THREAD_MESSAGE_PAGE_SIZE) return { reason: 'too-many' };
  // Fewer messages than the ones that would stay: the thread was rewound.
  return toRead >= 1 ? { keep } : { reason: 'not-joined' };
}

/**
 * Whether `messages`, the newest of the thread, have as many tool calls and
 * answers as `mark` counts (`calls:answered:size`). The size is not compared:
 * the server counts the bytes of outputs the client has only a part of.
 */
function matchesToolCallMark(messages: ThreadMessage[], mark: string | undefined): boolean {
  const toolCalls = messages.flatMap((m) => m.toolCalls ?? []);
  const answered = toolCalls.filter((tc) => tc.output != null).length;
  return mark?.startsWith(`${toolCalls.length}:${answered}:`) ?? false;
}

function lastUserMessageOf(messages: ThreadMessage[]): ThreadMessage | undefined {
  return messages.findLast((m) => m.role === 'user');
}

/**
 * `kept`'s first `keep` messages followed by `page` (the messages after the
 * last of those), or `null` when the two do not join into the thread's history.
 */
function joinMessages(
  kept: ThreadDetail,
  page: MessagesPage,
  keep: number,
): ThreadMessage[] | null {
  if (page.hasMoreAfter) return null;
  const joined = [...kept.messages.slice(0, keep), ...page.messages];
  // An edited message moves to the end of the history: it would be there twice.
  if (new Set(joined.map((m) => m.id)).size !== joined.length) return null;
  return (kept.windowStart ?? 0) + joined.length === page.total ? joined : null;
}

/** The window of the newest `THREAD_MESSAGE_PAGE_SIZE` of `joined`, as a full load answers it. */
function newestWindow(kept: ThreadDetail, probe: ThreadDetail, joined: ThreadMessage[]) {
  const dropped = Math.max(0, joined.length - THREAD_MESSAGE_PAGE_SIZE);
  const messages = joined.slice(dropped);
  const windowStart = (kept.windowStart ?? 0) + dropped;
  const sectionUser = lastUserMessageOf(joined.slice(0, dropped)) ?? kept.leadingUserMessage;
  const leadingUserMessage: Message | undefined =
    messages[0]?.role === 'user' ? undefined : sectionUser;
  return {
    messages,
    hasMore: windowStart > 0,
    hasMoreAfter: false,
    total: windowStart + messages.length,
    windowStart,
    leadingUserMessage,
    // The page is newer than the probe.
    lastUserMessage: lastUserMessageOf(messages) ?? probe.lastUserMessage,
  };
}

/** The kept snapshot brought up to date, or why it must be loaded in full. */
async function updateSnapshot(
  threadId: string,
  kept: ThreadDetail,
  probe: ThreadDetail,
  anchorId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<Updated> {
  const plan = updatePlan(kept, probe, anchorId);
  if ('reason' in plan) return plan;
  const cursor = kept.messages[plan.keep - 1]?.timestamp;
  if (!cursor) return { reason: 'window' };
  const page = await api.getThreadMessages(
    threadId,
    cursor,
    THREAD_MESSAGE_PAGE_SIZE,
    'after',
    signal,
  );
  if (page.isErr()) return { reason: 'page-failed' };
  const joined = joinMessages(kept, page.value, plan.keep);
  if (!joined) return { reason: 'not-joined' };
  const thread: ThreadDetail = { ...probe, ...newestWindow(kept, probe, joined) };
  if (!coversOpenPosition(thread, anchorId)) return { reason: 'window' };
  if (
    !SETTLED_STATUSES.has(kept.status) &&
    !matchesToolCallMark(thread.messages, probe.toolCallMark)
  ) {
    return { reason: 'tool-calls' };
  }
  return { thread };
}

/** The probe's thread fields with the kept message window. */
function mergeKeptWindow(kept: ThreadDetail, probe: ThreadDetail): ThreadDetail {
  return {
    ...probe,
    messages: kept.messages,
    hasMore: kept.hasMore,
    hasMoreAfter: kept.hasMoreAfter,
    total: kept.total,
    windowStart: kept.windowStart,
    leadingUserMessage: kept.leadingUserMessage,
  };
}

/**
 * A progress the server does not take for "at the bottom", where it ignores the
 * anchor. It is only used when the anchor is no longer in the thread.
 */
const NEAR_END = 0.998;

/**
 * Whether the window has the message the user had read up to, so the "New" line
 * has a place in it. When more was written than one page holds, the thread is
 * loaded around that message; with less, that window is the newest page as well.
 */
function holdsSeenEnd(thread: ThreadWithMessages, seenEnd: string | undefined): boolean {
  return !thread.hasMore || !seenEnd || thread.messages.some((m) => m.id === seenEnd);
}

function recordLoad(
  source: ThreadLoadSource,
  mode: 'full' | 'reused' | 'updated' | 'changed',
  reason?: FullLoadReason,
): void {
  metric('thread.load.fetch', 1, {
    unit: '1',
    attributes: { source, mode, ...(reason && { reason }) },
  });
}

/**
 * `threads.get` for opening a thread: a kept snapshot confirmed by a
 * one-message probe, or extended with the messages it lacks, when possible;
 * else the full page of messages.
 */
export async function fetchThreadForOpen(
  threadId: string,
  source: ThreadLoadSource,
  signal?: AbortSignal,
): Promise<Awaited<ReturnType<typeof api.getThread>>> {
  const scrollOptions = loadThreadScrollFetchOptions(threadId);
  // The scroll position the user left on purpose comes before the "New" line.
  const seenEnd = scrollOptions.messageAnchorId ? undefined : loadSeenMark(threadId)?.messageId;
  const kept = retained.get(threadId);
  if (kept) {
    const probe = await api.getThread(threadId, 1, signal);
    if (probe.isErr()) {
      retained.delete(threadId);
      return probe;
    }
    if (canReuseMessages(kept, probe.value, scrollOptions.messageAnchorId)) {
      const merged = mergeKeptWindow(kept, probe.value);
      retainThreadSnapshot(threadId, merged);
      recordLoad(source, 'reused');
      return probe.map(() => merged);
    }
    const updated = await updateSnapshot(
      threadId,
      kept,
      probe.value,
      scrollOptions.messageAnchorId,
      signal,
    );
    if ('thread' in updated && holdsSeenEnd(updated.thread, seenEnd)) {
      retainThreadSnapshot(threadId, updated.thread);
      recordLoad(source, 'updated');
      return probe.map(() => updated.thread);
    }
    recordLoad(source, 'changed', 'reason' in updated ? updated.reason : 'seen-mark');
  } else {
    recordLoad(source, 'full', 'not-kept');
  }
  const full = await api.getThread(
    threadId,
    THREAD_MESSAGE_PAGE_SIZE,
    signal,
    seenEnd ? { messageProgress: NEAR_END, messageAnchorId: seenEnd } : scrollOptions,
  );
  if (full.isOk()) retainThreadSnapshot(threadId, full.value);
  else retained.delete(threadId);
  return full;
}
