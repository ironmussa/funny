import { describe, expect, test } from 'bun:test';

import { buildTodoSnapshots, type TodoToolCall } from '@/lib/todo-snapshots';

function create(id: string, n: number | null, subject: string, activeForm?: string): TodoToolCall {
  return {
    id,
    name: 'TaskCreate',
    input: JSON.stringify({
      subject,
      description: 'details',
      activeForm, // JSON.stringify drops it when undefined
    }),
    output: n == null ? null : `Task #${n} created successfully: ${subject}`,
  };
}

function update(
  id: string,
  input: Record<string, unknown>,
  parentToolCallId?: string,
): TodoToolCall {
  return { id, name: 'TaskUpdate', input: JSON.stringify(input), parentToolCallId };
}

describe('buildTodoSnapshots', () => {
  test('replays TaskCreate / TaskUpdate into the whole list after each call', () => {
    const snapshots = buildTodoSnapshots([
      create('c1', 1, 'Write the test', 'Writing the test'),
      create('c2', 2, 'Fix the bug'),
      update('u1', { taskId: '1', status: 'in_progress' }),
      update('u2', { taskId: '1', status: 'completed' }),
      update('u3', { taskId: '2', status: 'in_progress' }),
    ]);

    expect(snapshots.map((s) => s.toolCallId)).toEqual(['c1', 'c2', 'u1', 'u2', 'u3']);
    expect(snapshots[1].todos).toEqual([
      { content: 'Write the test', status: 'pending', activeForm: 'Writing the test' },
      { content: 'Fix the bug', status: 'pending' },
    ]);
    const last = snapshots[4];
    expect(last.todos.map((t) => t.status)).toEqual(['completed', 'in_progress']);
    expect(last.progress).toEqual({ completed: 1, total: 2 });
  });

  test('uses the id from the output, removes deleted tasks and renames on update', () => {
    const snapshots = buildTodoSnapshots([
      create('c1', 5, 'First'),
      create('c2', 6, 'Second'),
      update('u1', { taskId: '5', status: 'deleted' }),
      update('u2', { taskId: '6', subject: 'Second, renamed' }),
    ]);

    expect(snapshots.at(-1)?.todos).toEqual([{ content: 'Second, renamed', status: 'pending' }]);
  });

  test('a running TaskCreate (no output yet) takes the next number', () => {
    const snapshots = buildTodoSnapshots([
      create('c1', 1, 'First'),
      create('c2', null, 'Second'),
      update('u1', { taskId: '2', status: 'completed' }),
    ]);

    expect(snapshots.at(-1)?.todos.map((t) => t.status)).toEqual(['pending', 'completed']);
  });

  test('skips an update to a task created before the loaded messages', () => {
    const snapshots = buildTodoSnapshots([update('u1', { taskId: '3', status: 'completed' })]);
    expect(snapshots).toEqual([]);
  });

  test('a sub-agent task update changes the session list, shown as the main agent', () => {
    const snapshots = buildTodoSnapshots([
      create('c1', 1, 'First'),
      update('u1', { taskId: '1', status: 'completed' }, 'agent-1'),
    ]);
    expect(snapshots.at(-1)?.parentToolCallId).toBeUndefined();
    expect(snapshots.at(-1)?.progress).toEqual({ completed: 1, total: 1 });
  });

  test('keeps TodoWrite snapshots, with their sub-agent', () => {
    const snapshots = buildTodoSnapshots([
      {
        id: 't1',
        name: 'TodoWrite',
        input: { todos: [{ content: 'A', status: 'completed' }] },
        parentToolCallId: 'agent-1',
      },
    ]);
    expect(snapshots).toEqual([
      {
        todos: [{ content: 'A', status: 'completed', activeForm: undefined }],
        toolCallId: 't1',
        progress: { completed: 1, total: 1 },
        parentToolCallId: 'agent-1',
      },
    ]);
  });
});
