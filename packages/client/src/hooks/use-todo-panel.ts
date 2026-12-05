import { useMemo } from 'react';

import { buildTodoSnapshots, collectTodoToolCalls } from '@/lib/todo-snapshots';
import type { TodoSnapshot } from '@/lib/todo-snapshots';
import { useThreadMessages } from '@/stores/thread-context';

export type { TodoSnapshot } from '@/lib/todo-snapshots';

export interface AgentTodos {
  /** Latest task-list snapshot from the main agent (no parentToolCallId). */
  mainAgent: TodoSnapshot | null;
  /** Latest TodoWrite snapshot per sub-agent, keyed by parent Task tool call ID. */
  bySubAgent: Map<string, TodoSnapshot>;
}

/**
 * Returns all task-list snapshots in chronological order (TodoWrite, and the
 * list replayed from TaskCreate / TaskUpdate).
 * Each snapshot represents the full todo state at that point in the conversation.
 */
function useTodoSnapshots(): TodoSnapshot[] {
  const messages = useThreadMessages();
  return useMemo(
    () => (messages ? buildTodoSnapshots(collectTodoToolCalls(messages)) : []),
    [messages],
  );
}

/**
 * The position of each todo snapshot in the thread, by the tool call that wrote it.
 *
 * The map is the same object until a snapshot is added or removed. The
 * snapshots are rebuilt from the messages on every streamed event, and every
 * message row takes this map as a prop: a new map per event re-rendered every
 * row of the thread, whatever the event changed.
 */
export function useTodoSnapshotIndex(): Map<string, number> {
  const snapshots = useTodoSnapshots();
  // A tool call id holds no line break, so the joined ids say which map this is.
  const idsKey = snapshots.map((s) => s.toolCallId).join('\n');
  return useMemo(
    () => new Map((idsKey ? idsKey.split('\n') : []).map((id, index) => [id, index])),
    [idsKey],
  );
}

/**
 * Returns the latest snapshot grouped by agent.
 * Main agent todos have no parentToolCallId; sub-agent todos are keyed by their parent Task ID.
 */
export function useTodoSnapshotsByAgent(): AgentTodos {
  const snapshots = useTodoSnapshots();

  return useMemo(() => {
    let mainAgent: TodoSnapshot | null = null;
    const bySubAgent = new Map<string, TodoSnapshot>();

    // Last snapshot per agent wins (represents the most recent state)
    for (const snap of snapshots) {
      if (snap.parentToolCallId) {
        bySubAgent.set(snap.parentToolCallId, snap);
      } else {
        mainAgent = snap;
      }
    }

    return { mainAgent, bySubAgent };
  }, [snapshots]);
}
