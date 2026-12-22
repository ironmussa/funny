import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

const runWorkflow = vi.fn();
const getThreadWorkflow = vi.fn();
mock.module('@/lib/api', () => ({ api: { runWorkflow, getThreadWorkflow } }));
const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
mock.module('@/components/ui/toast', () => ({ toast }));

import { runWorkflowOnThread } from '@/lib/run-workflow';

const thread = { id: 't1', projectId: 'p1' };
const t = ((key: string) => key) as never;

describe('runWorkflowOnThread', () => {
  beforeEach(() => {
    for (const fn of [runWorkflow, getThreadWorkflow, ...Object.values(toast)]) fn.mockReset();
  });

  test("offers the thread's own version by its file, and runs it only on the click", async () => {
    runWorkflow.mockReturnValueOnce(
      errAsync({ type: 'CONFLICT', message: 'differs', code: 'workflow-differs' }),
    );
    getThreadWorkflow.mockReturnValue(
      okAsync({ summary: { digest: 'd2', filePath: '/wt/.funny/workflows/ship.yaml' } }),
    );
    const onStarted = vi.fn();
    expect(await runWorkflowOnThread(thread, 'ship', { digest: 'd1' }, t, onStarted)).toBeNull();
    expect(runWorkflow).toHaveBeenCalledTimes(1);
    const options = toast.warning.mock.calls[0][1];
    expect(options.description).toBe('/wt/.funny/workflows/ship.yaml');

    runWorkflow.mockReturnValueOnce(okAsync({ runId: 'run-1' }));
    options.action.onClick();
    await Promise.resolve();
    await new Promise((done) => setTimeout(done, 0));
    expect(runWorkflow).toHaveBeenLastCalledWith('ship', { digest: 'd2', threadId: 't1' });
    expect(onStarted).toHaveBeenCalledWith('run-1');
  });

  test('any other failure is only reported', async () => {
    runWorkflow.mockReturnValue(errAsync({ type: 'INTERNAL', message: 'offline' }));
    expect(await runWorkflowOnThread(thread, 'ship', {}, t)).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('offline');
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
