/**
 * Which tool calls are still in progress, so a card can show a spinner only
 * while its call really runs. A call without output is not enough: a call can
 * end with no output, or be cut off when the thread stops.
 *
 * A call is in progress when, all of:
 * - the thread is `running`;
 * - it has no output;
 * - it belongs to the current turn (after the last user message);
 * - no later call at its level (the thread itself, or the same subagent) comes
 *   from another assistant message: the agent only writes its next message
 *   once every result of the previous one came back;
 * - its subagent call, if it has one, is itself in progress.
 */

interface ToolCallLike {
  id: string;
  output?: string | null;
  parentToolCallId?: string | null;
}

interface MessageLike {
  id: string;
  role: string;
  toolCalls?: ToolCallLike[];
}

const EMPTY: ReadonlySet<string> = new Set();
const ROOT_LEVEL = '';

/** The level a call belongs to: the thread itself, or its subagent call. */
function levelOf(tc: ToolCallLike): string {
  return tc.parentToolCallId ?? ROOT_LEVEL;
}

/** Every call of the turn, with the id of the message that holds it. */
function* callsOf(turn: readonly MessageLike[]): Generator<[string, ToolCallLike]> {
  for (const msg of turn) for (const tc of msg.toolCalls ?? []) yield [msg.id, tc];
}

/** The last assistant message that holds a call, per level. */
function lastMessageByLevel(turn: readonly MessageLike[]): Map<string, string> {
  const last = new Map<string, string>();
  for (const [messageId, tc] of callsOf(turn)) last.set(levelOf(tc), messageId);
  return last;
}

/** Calls with no output in the last message of their level. */
function candidateCalls(turn: readonly MessageLike[]): Map<string, ToolCallLike> {
  const last = lastMessageByLevel(turn);
  const candidates = new Map<string, ToolCallLike>();
  for (const [messageId, tc] of callsOf(turn)) {
    if (!tc.output && last.get(levelOf(tc)) === messageId) candidates.set(tc.id, tc);
  }
  return candidates;
}

/** A candidate whose subagent call, if any, is itself pending. */
function isPending(tc: ToolCallLike, candidates: Map<string, ToolCallLike>, depth = 0): boolean {
  if (!tc.parentToolCallId) return true;
  const parent = candidates.get(tc.parentToolCallId);
  // Depth guards against a malformed parent cycle.
  return parent !== undefined && depth < 16 && isPending(parent, candidates, depth + 1);
}

export function pendingToolCallIds(
  messages: readonly MessageLike[],
  threadStatus: string | undefined,
): ReadonlySet<string> {
  if (threadStatus !== 'running') return EMPTY;
  const turn = messages.slice(messages.findLastIndex((m) => m.role === 'user') + 1);
  const candidates = candidateCalls(turn);
  const pending = new Set<string>();
  for (const tc of candidates.values()) if (isPending(tc, candidates)) pending.add(tc.id);
  return pending.size ? pending : EMPTY;
}
