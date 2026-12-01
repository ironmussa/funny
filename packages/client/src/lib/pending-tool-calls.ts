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

export function pendingToolCallIds(
  messages: readonly MessageLike[],
  threadStatus: string | undefined,
): ReadonlySet<string> {
  if (threadStatus !== 'running') return EMPTY;

  const turnStart = messages.findLastIndex((m) => m.role === 'user') + 1;
  const turn = messages.slice(turnStart);

  // The last assistant message that holds a call, per level.
  const lastMessageByLevel = new Map<string, string>();
  for (const msg of turn) {
    for (const tc of msg.toolCalls ?? []) {
      lastMessageByLevel.set(tc.parentToolCallId ?? ROOT_LEVEL, msg.id);
    }
  }

  const candidates = new Map<string, ToolCallLike>();
  for (const msg of turn) {
    for (const tc of msg.toolCalls ?? []) {
      if (tc.output) continue;
      if (lastMessageByLevel.get(tc.parentToolCallId ?? ROOT_LEVEL) !== msg.id) continue;
      candidates.set(tc.id, tc);
    }
  }

  const isPending = (tc: ToolCallLike, depth = 0): boolean => {
    if (!tc.parentToolCallId) return true;
    const parent = candidates.get(tc.parentToolCallId);
    // Depth guards against a malformed parent cycle.
    return parent !== undefined && depth < 16 && isPending(parent, depth + 1);
  };

  const pending = new Set<string>();
  for (const tc of candidates.values()) if (isPending(tc)) pending.add(tc.id);
  return pending.size ? pending : EMPTY;
}
