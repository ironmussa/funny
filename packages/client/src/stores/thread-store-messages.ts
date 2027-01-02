/**
 * Pure message-list helpers for the thread store: reconciling optimistic
 * echoes with their persisted copies, merging a resync window and folding a
 * fetched page into the loaded payload. No store access, no side effects.
 */
import type { Message, MessageImage } from '@funny/shared';

import type { ThreadWithMessages } from './thread-types';

export type LocalMessage = Message & { toolCalls?: any[] };

const DEQUEUED_MESSAGE_ID_PREFIX = 'dequeued-';

/** Id prefix for user bubbles appended locally by `appendOptimisticMessage`.
 *  The persisted copy of the same message arrives later under a server id, so
 *  merge/pagination must reconcile the two by content — the prefix is what
 *  tells them a local message is a reconcilable echo rather than history. */
export const OPTIMISTIC_MESSAGE_ID_PREFIX = 'optimistic-';

/** True for local-only user messages (optimistic bubble or dequeued echo)
 *  that a server-persisted copy with the same content should supersede. */
export function isLocalEchoUserMessage(m: Pick<LocalMessage, 'id' | 'role'>): boolean {
  return (
    m.role === 'user' &&
    (m.id.startsWith(OPTIMISTIC_MESSAGE_ID_PREFIX) || m.id.startsWith(DEQUEUED_MESSAGE_ID_PREFIX))
  );
}

/**
 * What tells an image apart in both of its forms: a local echo holds the
 * base64 the user pasted, its stored copy a reference with the same length.
 */
function imageDedupKey({ source }: MessageImage): string {
  const length = source.type === 'url' ? source.base64Length : source.data.length;
  return `${source.media_type}:${length}`;
}

function userMessageDedupKey(message: Pick<LocalMessage, 'role' | 'content' | 'images'>): string {
  return message.role === 'user'
    ? `${message.content}\u0000${(message.images ?? []).map(imageDedupKey).join()}`
    : '';
}

/** Ids of the local bubbles whose stored copy came with `fresh`: a fresh user
 *  message that is new here, one bubble each, the oldest first. One that is
 *  already loaded is an earlier message with the same text. */
function supersededEchoes(local: LocalMessage[], fresh: LocalMessage[]): Set<string> {
  const localIds = new Set(local.map((m) => m.id));
  const newCopies = new Map<string, number>();
  for (const m of fresh) {
    if (m.role !== 'user' || localIds.has(m.id)) continue;
    const key = userMessageDedupKey(m);
    newCopies.set(key, (newCopies.get(key) ?? 0) + 1);
  }

  const superseded = new Set<string>();
  for (const m of local.filter(isLocalEchoUserMessage)) {
    const key = userMessageDedupKey(m);
    const copies = newCopies.get(key) ?? 0;
    if (copies === 0) continue;
    newCopies.set(key, copies - 1);
    superseded.add(m.id);
  }
  return superseded;
}

/** Merge fresh server messages into the local cache.
 *  Fresh messages are the source of truth for their timestamp window — they
 *  replace local copies by ID and recover anything missed while the WS was
 *  disconnected. Older paginated messages and locally-newer optimistic
 *  messages are preserved. */
export function mergeMessagesById(local: LocalMessage[], fresh: LocalMessage[]): LocalMessage[] {
  if (fresh.length === 0) return local;

  const freshTimes = fresh.map((m) => new Date(m.timestamp).getTime());
  const oldest = Math.min(...freshTimes);
  const newest = Math.max(...freshTimes);
  const freshIds = new Set(fresh.map((m) => m.id));
  const superseded = supersededEchoes(local, fresh);

  const before: LocalMessage[] = [];
  const after: LocalMessage[] = [];
  for (const m of local) {
    if (freshIds.has(m.id) || superseded.has(m.id)) continue;
    const t = new Date(m.timestamp).getTime();
    if (t < oldest) before.push(m);
    else if (t > newest) after.push(m);
    // Within the fresh window but not in fresh — likely an optimistic
    // duplicate the server has since superseded; drop it.
  }
  return [...before, ...fresh, ...after];
}

/**
 * Most messages a loaded thread payload keeps (three pages). Paging and live
 * appends extend the window at one end; past the cap the OTHER end is dropped
 * (with the tool calls nested in its messages) and flagged as loadable again
 * (`hasMore` / `hasMoreAfter`), so a long read does not keep every page.
 */
export const MAX_LOADED_MESSAGES = 600;

type WindowFields = Pick<
  ThreadWithMessages,
  'messages' | 'hasMore' | 'hasMoreAfter' | 'windowStart' | 'leadingUserMessage'
>;

/**
 * Drop the oldest messages beyond `cap` after the window grew at its newest
 * end. The dropped range becomes loadable again (`hasMore`), `windowStart`
 * moves past it, and the last user message it held becomes the leading user
 * message, so a window that now starts mid-turn still shows its prompt.
 * Returns the fields unchanged when the window fits.
 */
export function trimWindowHead(
  t: Pick<WindowFields, 'hasMore' | 'windowStart' | 'leadingUserMessage'>,
  messages: LocalMessage[],
  cap: number = MAX_LOADED_MESSAGES,
): Pick<WindowFields, 'messages' | 'hasMore' | 'windowStart' | 'leadingUserMessage'> {
  const dropped = messages.length - cap;
  if (dropped <= 0) {
    return {
      messages,
      hasMore: t.hasMore,
      windowStart: t.windowStart,
      leadingUserMessage: t.leadingUserMessage,
    };
  }
  let leadingUserMessage = t.leadingUserMessage;
  for (let i = dropped - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      leadingUserMessage = messages[i];
      break;
    }
  }
  return {
    messages: messages.slice(dropped),
    hasMore: true,
    windowStart: (t.windowStart ?? 0) + dropped,
    leadingUserMessage,
  };
}

/**
 * Drop the newest messages beyond `cap` after the window grew at its oldest
 * end (an older page). The dropped range becomes loadable again
 * (`hasMoreAfter`); `windowStart` is unaffected.
 */
export function trimWindowTail(
  t: Pick<WindowFields, 'hasMoreAfter'>,
  messages: LocalMessage[],
  cap: number = MAX_LOADED_MESSAGES,
): Pick<WindowFields, 'messages' | 'hasMoreAfter'> {
  if (messages.length <= cap) return { messages, hasMoreAfter: t.hasMoreAfter };
  return { messages: messages.slice(0, cap), hasMoreAfter: true };
}

/**
 * Append live messages (WebSocket, local echoes) to the newest end of a loaded
 * window, trimming its oldest end past the cap.
 */
export function appendLiveMessages(
  t: ThreadWithMessages,
  appended: LocalMessage[],
): Pick<WindowFields, 'messages' | 'hasMore' | 'windowStart' | 'leadingUserMessage'> {
  return trimWindowHead(t, [...t.messages, ...appended]);
}

type RefreshedWindow = WindowFields & Pick<ThreadWithMessages, 'totalMessages'>;

/** A refetched thread's message window, as the server answers it. */
type FetchedWindow = Pick<
  ThreadWithMessages,
  'messages' | 'hasMore' | 'hasMoreAfter' | 'windowStart' | 'leadingUserMessage'
> & { total?: number };

/**
 * Merge a refetched window into the loaded one, so that what is loaded stays one
 * range without holes. The fetched window is centered on the reader's place, so
 * it may end before the newest message (`hasMoreAfter`), or start after the
 * loaded ones when more than a page was missed. Paging only extends the two
 * ends: a hole inside, or an end that is not flagged, would never be filled, and
 * the events of the missing range would pile up in one place.
 */
export function mergeRefreshedWindow(
  current: RefreshedWindow,
  fresh: FetchedWindow,
): RefreshedWindow {
  const totalMessages = fresh.total ?? current.totalMessages;
  const freshIds = new Set(fresh.messages.map((m) => m.id));
  const merged = mergeMessagesById(current.messages, fresh.messages);
  const start = merged.findIndex((m) => freshIds.has(m.id));
  if (start < 0) {
    const { messages, hasMore, hasMoreAfter, windowStart, leadingUserMessage } = current;
    return { messages, hasMore, hasMoreAfter, windowStart, leadingUserMessage, totalMessages };
  }

  const joined = current.messages.some((m) => freshIds.has(m.id));
  const older = joined || !fresh.hasMore ? merged.slice(0, start) : [];
  const newest = refreshedNewestEnd(current, fresh, merged.slice(start + fresh.messages.length));
  const oldest = older.length > 0 ? current : fresh;
  return {
    messages: [...older, ...fresh.messages, ...newest.messages],
    hasMore: oldest.hasMore ?? current.hasMore,
    hasMoreAfter: newest.hasMoreAfter,
    windowStart: oldest.windowStart ?? current.windowStart,
    leadingUserMessage: oldest.leadingUserMessage,
    totalMessages,
  };
}

/** Which loaded messages newer than the fetched window stay, and whether more follow them. */
function refreshedNewestEnd(
  current: RefreshedWindow,
  fresh: FetchedWindow,
  newer: LocalMessage[],
): Pick<WindowFields, 'messages' | 'hasMoreAfter'> {
  if (!fresh.hasMoreAfter) {
    return { messages: newer, hasMoreAfter: fresh.hasMoreAfter ?? current.hasMoreAfter };
  }
  const stored = newer.filter((m) => !isLocalEchoUserMessage(m));
  // The loaded window already ended early: live messages were not appended to it.
  if (current.hasMoreAfter && stored.length > 0) return { messages: newer, hasMoreAfter: true };
  const end = (fresh.windowStart ?? 0) + fresh.messages.length;
  const complete = fresh.total !== undefined && stored.length >= fresh.total - end;
  if (complete) return { messages: newer, hasMoreAfter: false };
  // Some were missed among them: paging reads them again, in order.
  return { messages: newer.filter(isLocalEchoUserMessage), hasMoreAfter: true };
}

/** Prepend an older page, dropping ids already loaded (overlapping timestamps).
 *  Returns the merged messages, how many were new, and the leading user
 *  message to keep (cleared when it is now part of the loaded window). */
export function prependOlderMessages(
  t: ThreadWithMessages,
  olderMessages: LocalMessage[],
  leadingUserMessage: LocalMessage | undefined,
) {
  const existingIds = new Set(t.messages.map((m) => m.id));
  const newMessages = olderMessages.filter((m) => !existingIds.has(m.id));
  const messages = [...newMessages, ...t.messages];
  const leadingUserAlreadyLoaded =
    leadingUserMessage != null && messages.some((m) => m.id === leadingUserMessage.id);
  return {
    messages,
    added: newMessages.length,
    leadingUserMessage: leadingUserAlreadyLoaded ? undefined : leadingUserMessage,
  };
}

/** Append a newer page. A just-sent follow-up lives locally as an optimistic
 *  bubble whose random id never matches the persisted row, and the persisted
 *  copy is always newer than the bubble's timestamp — so it lands in this
 *  'after' page. Reconcile it onto the bubble (adopting the server id)
 *  instead of appending a second identical user card. */
export function appendNewerMessages(t: ThreadWithMessages, newerMessages: LocalMessage[]) {
  const existingIds = new Set(t.messages.map((m) => m.id));
  let baseMessages = t.messages;
  let lastUserMessage = t.lastUserMessage;
  const appended: LocalMessage[] = [];
  for (const m of newerMessages) {
    if (existingIds.has(m.id)) continue;
    const echoIdx =
      m.role === 'user'
        ? baseMessages.findIndex(
            (lm) =>
              isLocalEchoUserMessage(lm) && userMessageDedupKey(lm) === userMessageDedupKey(m),
          )
        : -1;
    if (echoIdx >= 0) {
      const reconciled = { ...baseMessages[echoIdx], ...m };
      const echoId = baseMessages[echoIdx].id;
      baseMessages = baseMessages.map((lm, i) => (i === echoIdx ? reconciled : lm));
      if (lastUserMessage?.id === echoId) lastUserMessage = reconciled;
      continue;
    }
    appended.push(m);
  }
  return { messages: [...baseMessages, ...appended], lastUserMessage };
}

/** Server id of the persisted copy of a local echo (`optimistic-…` /
 *  `dequeued-…`). Server routes that take a message id (fork, rewind) only
 *  know persisted ids, so the echo is matched to the persisted user messages
 *  by content; when the same text was sent several times, by its rank from the
 *  end among those copies. Falls back to its rank among all user messages from
 *  the end (the server may store a prompt's content differently, e.g. with
 *  file references). Undefined when `echoId` is not a loaded local echo or no
 *  persisted copy is found. */
export function findPersistedEchoId(
  local: LocalMessage[],
  echoId: string,
  persisted: LocalMessage[],
): string | undefined {
  const echoIdx = local.findIndex((m) => m.id === echoId);
  if (echoIdx < 0 || !isLocalEchoUserMessage(local[echoIdx])) return undefined;
  const echoKey = userMessageDedupKey(local[echoIdx]);
  const localUsersAfter = local.slice(echoIdx + 1).filter((m) => m.role === 'user');
  const persistedUsers = persisted.filter((m) => m.role === 'user');

  const sameContent = persistedUsers.filter((m) => userMessageDedupKey(m) === echoKey);
  const sameContentAfter = localUsersAfter.filter((m) => userMessageDedupKey(m) === echoKey).length;
  const match =
    sameContent[sameContent.length - 1 - sameContentAfter] ??
    persistedUsers[persistedUsers.length - 1 - localUsersAfter.length];
  // An id already loaded is an older message: the echo is not stored yet.
  if (!match || local.some((m) => m.id === match.id)) return undefined;
  return match.id;
}

/**
 * The thread with its last prompt under the id the server stored it by, when
 * the prompt is still a local echo. `storedId` is the one a turn's outcome
 * names, so the outcome is found once another prompt follows. Unchanged when
 * the id is already loaded or the last prompt is not an echo.
 */
export function adoptStoredPromptId(t: ThreadWithMessages, storedId: string): ThreadWithMessages {
  const echo = t.messages.findLast((m) => m.role === 'user');
  if (!echo || !isLocalEchoUserMessage(echo) || t.messages.some((m) => m.id === storedId)) return t;
  const stored = { ...echo, id: storedId };
  return {
    ...t,
    messages: t.messages.map((m) => (m === echo ? stored : m)),
    lastUserMessage: t.lastUserMessage?.id === echo.id ? stored : t.lastUserMessage,
  };
}

/** Drop the last user message (a failed send) and point `lastUserMessage`
 *  back at the previous one. */
export function dropLastUserMessage(t: ThreadWithMessages): ThreadWithMessages {
  let lastUserIdx = -1;
  for (let i = t.messages.length - 1; i >= 0; i--) {
    if (t.messages[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return t;
  const nextMessages = t.messages.filter((_, i) => i !== lastUserIdx);
  const prevUserMsg = [...nextMessages].reverse().find((m) => m.role === 'user');
  return {
    ...t,
    messages: nextMessages,
    lastUserMessage: prevUserMsg ?? t.lastUserMessage,
  };
}
