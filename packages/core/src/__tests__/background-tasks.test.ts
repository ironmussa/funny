import { describe, expect, test } from 'bun:test';

import { BackgroundTasks } from '../agents/background-tasks.js';

const sys = (subtype: string, extra: Record<string, unknown> = {}) => ({
  type: 'system',
  subtype,
  ...extra,
});
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const toolResult = (toolUseId: string, content: unknown) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] },
});

const BASH_OUTPUT = '/tmp/claude-1000/-home-me-repo/3f2a/tasks/b1.output';
const bashResult =
  `Command running in background with ID: b1. Output is being written to: ${BASH_OUTPUT}. ` +
  'You will be notified when it completes.';

describe('BackgroundTasks', () => {
  // The order the real CLI sends a run_in_background Bash in (SDK 0.3.314).
  test('announces a background Bash with its command and output file, then its end', () => {
    const tasks = new BackgroundTasks();
    expect(
      tasks.observe(toolUse('tu1', 'Bash', { command: 'bun test', run_in_background: true })),
    ).toEqual([]);
    const task = { task_id: 'b1', task_type: 'local_bash', description: 'Run the suite' };
    expect(tasks.observe(sys('background_tasks_changed', { tasks: [task] }))).toEqual([]);
    expect(
      tasks.observe(sys('task_started', { ...task, tool_use_id: 'tu1', is_backgrounded: true })),
    ).toEqual([]);
    expect(tasks.size).toBe(1);

    expect(tasks.observe(toolResult('tu1', bashResult))).toEqual([
      {
        type: 'background_task_started',
        taskId: 'b1',
        taskType: 'local_bash',
        description: 'Run the suite',
        command: 'bun test',
        outputFile: BASH_OUTPUT,
      },
    ]);

    expect(
      tasks.observe(sys('task_updated', { task_id: 'b1', patch: { status: 'failed' } })),
    ).toEqual([{ type: 'background_task_ended', taskId: 'b1', status: 'failed' }]);
    expect(tasks.size).toBe(0);
    // The notification and the level change that follow announce nothing more.
    expect(tasks.observe(sys('task_notification', { task_id: 'b1', status: 'failed' }))).toEqual(
      [],
    );
    expect(tasks.observe(sys('background_tasks_changed', { tasks: [] }))).toEqual([]);
  });

  test('a background subagent is announced with the output file its tool result names', () => {
    const tasks = new BackgroundTasks();
    tasks.observe(toolUse('tu2', 'Agent', { description: 'Explore', prompt: 'Look around' }));
    tasks.observe(
      sys('task_started', {
        task_id: 'a9',
        task_type: 'local_agent',
        description: 'Explore the repo',
        tool_use_id: 'tu2',
        is_backgrounded: true,
      }),
    );
    const out = tasks.observe(
      toolResult('tu2', [
        {
          type: 'text',
          text: 'Async agent launched successfully.\noutput_file: /tmp/x/tasks/a9.output',
        },
      ]),
    );
    expect(out).toEqual([
      {
        type: 'background_task_started',
        taskId: 'a9',
        taskType: 'local_agent',
        description: 'Explore the repo',
        command: 'Explore the repo',
        outputFile: '/tmp/x/tasks/a9.output',
      },
    ]);
    expect(tasks.observe(sys('task_notification', { task_id: 'a9', status: 'stopped' }))).toEqual([
      { type: 'background_task_ended', taskId: 'a9', status: 'stopped' },
    ]);
  });

  test('a task no tool started is announced at once, without an output file', () => {
    const tasks = new BackgroundTasks();
    const out = tasks.observe(
      sys('task_started', {
        task_id: 'w1',
        task_type: 'local_workflow',
        description: 'spec',
        is_backgrounded: true,
      }),
    );
    expect(out).toEqual([
      {
        type: 'background_task_started',
        taskId: 'w1',
        taskType: 'local_workflow',
        description: 'spec',
        command: 'spec',
        outputFile: undefined,
      },
    ]);
    // Leaving the set without a status reads as completed.
    expect(tasks.observe(sys('background_tasks_changed', { tasks: [] }))).toEqual([
      { type: 'background_task_ended', taskId: 'w1', status: 'completed' },
    ]);
  });

  test('a foreground task moved to the background is announced once its result names the file', () => {
    const tasks = new BackgroundTasks();
    tasks.observe(toolUse('tu3', 'Bash', { command: 'sleep 600' }));
    tasks.observe(
      sys('task_started', {
        task_id: 'b3',
        task_type: 'local_bash',
        description: 'wait',
        tool_use_id: 'tu3',
        is_backgrounded: false,
      }),
    );
    expect(tasks.size).toBe(0);
    expect(
      tasks.observe(sys('task_updated', { task_id: 'b3', patch: { is_backgrounded: true } })),
    ).toEqual([]);
    const [started] = tasks.observe(toolResult('tu3', 'Moved to background: /t/tasks/b3.output'));
    expect(started).toMatchObject({
      taskId: 'b3',
      command: 'sleep 600',
      outputFile: '/t/tasks/b3.output',
    });
  });

  test('a task that ends before it is announced is never announced', () => {
    const tasks = new BackgroundTasks();
    tasks.observe(
      sys('task_started', { task_id: 'q1', tool_use_id: 'tu4', is_backgrounded: true }),
    );
    expect(tasks.observe(sys('task_notification', { task_id: 'q1', status: 'completed' }))).toEqual(
      [],
    );
    expect(tasks.observe(toolResult('tu4', '/t/tasks/q1.output'))).toEqual([]);
  });

  test('ambient tasks are neither tracked nor announced', () => {
    const tasks = new BackgroundTasks();
    const ambient = { task_id: 'm1', task_type: 'monitor', description: 'watch', ambient: true };
    expect(tasks.observe(sys('task_started', { ...ambient, is_backgrounded: true }))).toEqual([]);
    expect(tasks.observe(sys('background_tasks_changed', { tasks: [ambient] }))).toEqual([]);
    expect(tasks.size).toBe(0);
  });
});
