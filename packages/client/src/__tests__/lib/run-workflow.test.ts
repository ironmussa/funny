import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

const start = vi.fn();
const cancel = vi.fn();
const list = vi.fn();
mock.module('@/lib/api/workflow-runs', () => ({ workflowRunsApi: { start, cancel, list } }));
const getThreadWorkflow = vi.fn();
const listWorkflows = vi.fn();
mock.module('@/lib/api', () => ({ api: { getThreadWorkflow, listWorkflows } }));
const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
mock.module('@/components/ui/toast', () => ({ toast }));

import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';
import { runWorkflowOnThread } from '@/lib/run-workflow';
import { startWorkflowInvocation } from '@/lib/start-workflow-invocation';

const thread = { id: 't1', projectId: 'p1' };
const t = ((key: string) => key) as never;
const started = okAsync({ state: 'started', runId: 'run-1' });
const refused = (code: string, message = code) => errAsync({ type: 'CONFLICT', message, code });
const settled = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  replaceDataLayer(createDataLayer({ userId: 'u1' }));
  for (const fn of [start, cancel, list, getThreadWorkflow, listWorkflows]) fn.mockReset();
  for (const fn of Object.values(toast)) fn.mockReset();
});

describe('runWorkflowOnThread', () => {
  test("offers the thread's own version by its file, and runs it only on the click", async () => {
    start.mockReturnValueOnce(refused('workflow-differs'));
    getThreadWorkflow.mockReturnValue(
      okAsync({ summary: { digest: 'd2', filePath: '/wt/.funny/workflows/ship.yaml' } }),
    );
    const onStarted = vi.fn();
    expect(await runWorkflowOnThread(thread, 'ship', { digest: 'd1' }, t, onStarted)).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
    const options = toast.warning.mock.calls[0][1];
    expect(options.description).toBe('/wt/.funny/workflows/ship.yaml');

    start.mockReturnValueOnce(started);
    options.action.onClick();
    await settled();
    expect(start).toHaveBeenLastCalledWith({ digest: 'd2', id: 't1', name: 'ship' });
    expect(onStarted).toHaveBeenCalledWith('run-1');
  });

  test('a thread whose run still works offers to cancel that run', async () => {
    start.mockReturnValue(refused('workflow-run-working', 'The workflow "ship" is still working'));
    list.mockReturnValue(
      okAsync([
        { id: 'other', threadId: 't2', status: 'running' },
        { id: 'old', threadId: 't1', status: 'failed' },
        { id: 'busy', threadId: 't1', status: 'running' },
      ]),
    );
    cancel.mockReturnValue(okAsync({ ok: true }));
    expect(await runWorkflowOnThread(thread, 'ship', { digest: 'd1' }, t)).toBeNull();
    const [message, options] = toast.warning.mock.calls[0];
    expect(message).toBe('The workflow "ship" is still working');
    options.action.onClick();
    await settled();
    expect(cancel).toHaveBeenCalledWith('busy');
  });

  test('asks again while the worktree is being made', async () => {
    start.mockReturnValueOnce(okAsync({ state: 'preparing' })).mockReturnValueOnce(started);
    vi.useFakeTimers();
    try {
      const running = runWorkflowOnThread(thread, 'ship', { digest: 'd1' }, t);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      expect(toast.info).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2_000);
      expect(await running).toBe('run-1');
    } finally {
      vi.useRealTimers();
    }
    expect(start).toHaveBeenCalledTimes(2);
  });

  test('any other failure is only reported', async () => {
    start.mockReturnValue(errAsync({ type: 'INTERNAL', message: 'offline' }));
    expect(await runWorkflowOnThread(thread, 'ship', { digest: 'd1' }, t)).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('offline');
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe('startWorkflowInvocation', () => {
  test("runs the project's definition with the prompt and its references", async () => {
    listWorkflows.mockReturnValue(okAsync({ workflows: [{ name: 'ship', digest: 'd1' }] }));
    start.mockReturnValue(started);
    const refs = { fileReferences: [{ path: 'a.ts', type: undefined }] };
    const invocation = { workflowName: 'ship', prompt: 'do it' };
    expect(await startWorkflowInvocation(thread, invocation, refs, t)).toBe(true);
    expect(start).toHaveBeenCalledWith({
      id: 't1',
      name: 'ship',
      digest: 'd1',
      prompt: 'do it',
      inputs: { fileReferences: [{ path: 'a.ts' }] },
    });
  });

  test("a workflow the project does not have is looked for in the thread's checkout", async () => {
    listWorkflows.mockReturnValue(okAsync({ workflows: [] }));
    getThreadWorkflow.mockReturnValue(errAsync({ type: 'NOT_FOUND', message: 'No workflow ship' }));
    expect(await startWorkflowInvocation(thread, { workflowName: 'ship' }, {}, t)).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('No workflow ship');
  });
});
