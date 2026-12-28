/**
 * What of a thread the user has not seen: the comparison between where the
 * conversation ended when it left the screen and what is loaded now.
 *
 * Identity decides, not time: a live message is dated by this browser and the
 * same message read again by the runner, so their timestamps differ.
 */
import { isRunnerPromptAuthor, type MessageRole } from '@funny/shared';

import { isLocalEchoUserMessage } from '@/stores/thread-store-messages';

/** Where a conversation ended the last time it was on screen. */
export interface SeenMark {
  messageId: string;
  /** Length of that message's text: a message that grew since was not all seen. */
  chars: number;
  /** How many tool calls that message had. */
  calls: number;
  /** Its time, for when the message itself is no longer in the thread. */
  at: string;
}

interface SeenToolCall {
  id: string;
  timestamp?: string | null;
}

export interface SeenMessage {
  id: string;
  role: MessageRole;
  content?: string | null;
  timestamp: string;
  author?: string | null;
  toolCalls?: SeenToolCall[] | null;
}

/** The mark of a conversation whose newest messages are `messages`; null when it has none. */
export function seenMarkOf(messages: readonly SeenMessage[]): SeenMark | null {
  // A message only this browser has gets another id once the server stores it.
  const last = messages.findLast((message) => !isLocalEchoUserMessage(message));
  if (!last) return null;
  return {
    messageId: last.id,
    chars: last.content?.length ?? 0,
    calls: last.toolCalls?.length ?? 0,
    at: last.timestamp,
  };
}

/** A prompt the user sent, here or on another device, or one the runner sent to go on with a turn. */
function isKnownPrompt({ role, author }: SeenMessage): boolean {
  return role === 'user' && (!author || isRunnerPromptAuthor(author));
}

/** The message's text and its tool calls from `firstCall` on, as the ids their rows have. */
function itemIds(message: SeenMessage, text: boolean, firstCall: number, until?: string) {
  const calls = (message.toolCalls ?? []).slice(firstCall);
  return [
    ...(text && message.content?.trim() && writtenBy(message.timestamp, until) ? [message.id] : []),
    ...calls
      .filter((call) => writtenBy(call.timestamp ?? message.timestamp, until))
      .map((call) => call.id),
  ];
}

function writtenBy(timestamp: string, until: string | undefined): boolean {
  return until === undefined || timestamp <= until;
}

/** Index of the first message after the mark, or null when the mark is before the loaded ones. */
function firstAfterMark(
  messages: readonly SeenMessage[],
  mark: SeenMark,
  hasOlder: boolean,
): number | null {
  const seen = messages.findLastIndex((message) => message.id === mark.messageId);
  if (seen !== -1) return seen + 1;
  if (hasOlder && !messages.some((message) => message.timestamp <= mark.at)) return null;
  const after = messages.findIndex((message) => message.timestamp > mark.at);
  return after === -1 ? messages.length : after;
}

/**
 * The ids of what was written after `mark`, oldest first: texts and tool calls.
 * The user's own prompts are not among them. `null` when the thread goes on
 * before the loaded messages and the mark is there, so the first one is unknown.
 *
 * Without `until`, everything loaded counts (the moment the user comes back).
 * With it, only what was written up to then does: messages that a refetch
 * recovers later, not the ones that arrive while the user watches. A message
 * that grew is then not told from one that is growing, and is left out.
 */
export function unseenItemIds(
  messages: readonly SeenMessage[],
  mark: SeenMark,
  { hasOlder, until }: { hasOlder: boolean; until?: string },
): string[] | null {
  const start = firstAfterMark(messages, mark, hasOlder);
  if (start === null) return null;
  const last = messages[start - 1];
  const grown =
    last?.id === mark.messageId
      ? itemIds(
          last,
          until === undefined && (last.content?.length ?? 0) > mark.chars,
          mark.calls,
          until,
        )
      : [];
  const later = messages
    .slice(start)
    .flatMap((message) => (isKnownPrompt(message) ? [] : itemIds(message, true, 0, until)));
  return [...grown, ...later];
}
