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
 * kept messages when nothing they hold can have changed: the thread was and
 * still is settled, has as many messages, ends with the same message and that
 * message's tool calls are the same. Anything else, or a failed probe, loads
 * the thread in full as before. Every other field comes from the probe, so
 * status, title, cost, queue and pending approval are always current.
 */
import type { ThreadStatus, ThreadWithMessages, ToolCall } from '@funny/shared';
import type { Result } from 'neverthrow';

import { api } from '@/lib/api';
import { metric } from '@/lib/telemetry';
import { THREAD_MESSAGE_PAGE_SIZE } from '@/lib/thread-message-page';
import { loadThreadScrollFetchOptions } from '@/lib/thread-scroll-position';

type ThreadDetail =
  Awaited<ReturnType<typeof api.getThread>> extends Result<infer T, unknown> ? T : never;

/** Who loads the thread: the data actor (open, hover prefetch) or a grid column. */
export type ThreadLoadSource = 'data-actor' | 'live';

export const RETAINED_SNAPSHOTS = 4;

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

function retain(threadId: string, thread: ThreadDetail): void {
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

/**
 * Whether `kept`'s messages are still those the server would answer with,
 * judged from `probe` (the same thread fetched with one message).
 */
export function canReuseMessages(
  kept: ThreadWithMessages,
  probe: ThreadWithMessages,
  anchorId: string | undefined,
): boolean {
  if (!SETTLED_STATUSES.has(kept.status) || !SETTLED_STATUSES.has(probe.status)) return false;
  // The kept window must reach the newest message, and hold the message the
  // scroll position anchors on (the server would centre its window on it).
  if (kept.hasMoreAfter) return false;
  if (anchorId && !kept.messages.some((m) => m.id === anchorId)) return false;
  if (kept.total === undefined || kept.total !== probe.total) return false;
  const keptLast = kept.messages.at(-1);
  const probeLast = probe.messages.at(-1);
  if (!keptLast || !probeLast || keptLast.id !== probeLast.id) return false;
  return toolCallsKey(keptLast.toolCalls) === toolCallsKey(probeLast.toolCalls);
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

function recordLoad(source: ThreadLoadSource, mode: 'full' | 'reused' | 'changed'): void {
  metric('thread.load.fetch', 1, { unit: '1', attributes: { source, mode } });
}

/**
 * `threads.get` for opening a thread: a kept snapshot confirmed by a
 * one-message probe when possible, else the full page of messages.
 */
export async function fetchThreadForOpen(
  threadId: string,
  source: ThreadLoadSource,
  signal?: AbortSignal,
): Promise<Awaited<ReturnType<typeof api.getThread>>> {
  const scrollOptions = loadThreadScrollFetchOptions(threadId);
  const kept = retained.get(threadId);
  if (kept) {
    const probe = await api.getThread(threadId, 1, signal);
    if (probe.isErr()) {
      retained.delete(threadId);
      return probe;
    }
    if (canReuseMessages(kept, probe.value, scrollOptions.messageAnchorId)) {
      const merged = mergeKeptWindow(kept, probe.value);
      retain(threadId, merged);
      recordLoad(source, 'reused');
      return probe.map(() => merged);
    }
    recordLoad(source, 'changed');
  } else {
    recordLoad(source, 'full');
  }
  const full = await api.getThread(threadId, THREAD_MESSAGE_PAGE_SIZE, signal, scrollOptions);
  if (full.isOk()) retain(threadId, full.value);
  else retained.delete(threadId);
  return full;
}
