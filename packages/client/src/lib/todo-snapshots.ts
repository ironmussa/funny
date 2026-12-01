import type { JsonValue } from '@funny/shared/json';

import { formatInput, getTodos, isTodoToolName } from '@/components/tool-cards/utils';
import type { TodoItem } from '@/components/tool-cards/utils';

/**
 * The agent's task list, rebuilt from its tool calls.
 *
 * Two shapes of tool write it:
 * - `TodoWrite` (and the ACP / Codex equivalents) sends the WHOLE list on every call.
 * - Claude Code's `TaskCreate` / `TaskUpdate` send one change at a time: a create
 *   adds a task (its id is in the call's output, `Task #3 created successfully: …`)
 *   and an update changes one task's status or text by `taskId`.
 *
 * The task tools edit one list for the whole session, so their snapshots belong to
 * the main agent even when a sub-agent made the call.
 */

export interface TodoSnapshot {
  todos: TodoItem[];
  toolCallId: string;
  progress: { completed: number; total: number };
  /** If set, this TodoWrite came from a sub-agent (Task tool call with this ID). */
  parentToolCallId?: string;
}

export interface TodoToolCall {
  id: string;
  name: string;
  input: any;
  output?: string | null;
  parentToolCallId?: string;
}

/** Claude Code's incremental task-list tools. */
export function isTaskListToolName(name: string): boolean {
  return name === 'TaskCreate' || name === 'TaskUpdate';
}

/** Any tool call that writes the agent's task list. */
export function isTodoListToolName(name: string): boolean {
  return isTodoToolName(name) || isTaskListToolName(name);
}

type TaskEntry = { subject: string; activeForm?: string; status: TodoItem['status'] };

function isString(value: JsonValue | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

function taskStatus(value: JsonValue | undefined): TodoItem['status'] | 'deleted' | null {
  if (value === 'pending' || value === 'in_progress' || value === 'completed') return value;
  if (value === 'deleted') return 'deleted';
  return null;
}

/** The id a `TaskCreate` got, read from its output (`Task #3 created successfully`). */
function createdTaskId(output: string | null | undefined): string | null {
  const match = output?.match(/#(\d+)/);
  return match ? match[1] : null;
}

function snapshotOf(
  todos: TodoItem[],
  toolCallId: string,
  parentToolCallId?: string,
): TodoSnapshot {
  const completed = todos.filter((t) => t.status === 'completed').length;
  const snapshot: TodoSnapshot = {
    todos,
    toolCallId,
    progress: { completed, total: todos.length },
  };
  if (parentToolCallId) snapshot.parentToolCallId = parentToolCallId;
  return snapshot;
}

function applyTaskCall(tasks: Map<string, TaskEntry>, tc: TodoToolCall, nextId: number): number {
  const input = formatInput(tc.input);
  if (tc.name === 'TaskCreate') {
    if (!isString(input.subject)) return nextId;
    // Before the output arrives (the call is still running) the id is not known yet:
    // Claude Code numbers tasks in order, so the next number is the best guess.
    const id = createdTaskId(tc.output) ?? String(nextId);
    tasks.set(id, {
      subject: input.subject,
      activeForm: isString(input.activeForm) ? input.activeForm : undefined,
      status: 'pending',
    });
    return Math.max(nextId, Number(id) + 1);
  }
  const id = input.taskId == null ? null : String(input.taskId);
  const task = id ? tasks.get(id) : undefined;
  // An update to a task created before the loaded page is skipped: its text is unknown.
  if (!id || !task) return nextId;
  const status = taskStatus(input.status);
  if (status === 'deleted') {
    tasks.delete(id);
    return nextId;
  }
  tasks.set(id, {
    subject: isString(input.subject) ? input.subject : task.subject,
    activeForm: isString(input.activeForm) ? input.activeForm : task.activeForm,
    status: status ?? task.status,
  });
  return nextId;
}

function taskTodo(task: TaskEntry): TodoItem {
  const todo: TodoItem = { content: task.subject, status: task.status };
  if (task.activeForm) todo.activeForm = task.activeForm;
  return todo;
}

/** One snapshot per tool call that changed the list, in the order of the calls. */
export function buildTodoSnapshots(calls: TodoToolCall[]): TodoSnapshot[] {
  const snapshots: TodoSnapshot[] = [];
  const tasks = new Map<string, TaskEntry>();
  let nextId = 1;

  for (const tc of calls) {
    if (isTodoToolName(tc.name)) {
      const todos = getTodos(formatInput(tc.input));
      if (todos && todos.length > 0) {
        snapshots.push(snapshotOf(todos, tc.id, tc.parentToolCallId));
      }
    } else if (isTaskListToolName(tc.name)) {
      nextId = applyTaskCall(tasks, tc, nextId);
      if (tasks.size === 0) continue;
      const todos = [...tasks.values()].map(taskTodo);
      snapshots.push(snapshotOf(todos, tc.id));
    }
  }
  return snapshots;
}

/** Every task-list tool call of a thread's messages, in order. */
export function collectTodoToolCalls(
  messages: readonly { toolCalls?: readonly any[] }[],
): TodoToolCall[] {
  const calls: TodoToolCall[] = [];
  for (const msg of messages) {
    for (const tc of msg.toolCalls ?? []) {
      if (isTodoListToolName(tc.name)) calls.push(tc);
    }
  }
  return calls;
}
