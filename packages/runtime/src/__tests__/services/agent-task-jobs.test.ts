import { afterEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Job } from '@funny/shared';

const { fakeJobs, emitToUser, stopTask } = (() => ({
  fakeJobs: {
    insertJob: vi.fn(async (_row: Job) => {}),
    updateJob: vi.fn(async (_id: string, _patch: Record<string, unknown>) => true),
  },
  emitToUser: vi.fn((_userId: string, _event: Record<string, unknown>) => {}),
  stopTask: vi.fn(async (_threadId: string, _taskId: string) => true),
}))();

mock.module('../../services/agent-runner-control.js', () => ({
  stopAgentBackgroundTask: stopTask,
  isAgentRunning: () => true,
  isAgentStarting: () => false,
  startAgent: vi.fn(),
}));
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ jobs: fakeJobs }),
}));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser } }));

import {
  endAgentTaskJobs,
  jobStatusOfTaskEnd,
  recordAgentTaskEnded,
  recordAgentTaskStarted,
  resetAgentTaskJobsForTests,
  stopAgentTask,
} from '../../services/agent-task-jobs.js';

const started = {
  type: 'background_task_started' as const,
  taskId: 'b1',
  taskType: 'local_bash',
  description: 'Run the suite',
  command: 'bun test',
  outputFile: '/tmp/claude/tasks/b1.output',
};

afterEach(() => {
  resetAgentTaskJobsForTests();
  fakeJobs.insertJob.mockClear();
  fakeJobs.updateJob.mockReset();
  fakeJobs.updateJob.mockResolvedValue(true);
  emitToUser.mockClear();
  stopTask.mockClear();
});

function insertedJob() {
  return fakeJobs.insertJob.mock.calls[0][0];
}

describe('agent task jobs', () => {
  test('a started task becomes a running agent_task job of its thread, with no pid', async () => {
    await recordAgentTaskStarted('t1', 'u1', started);
    expect(insertedJob()).toMatchObject({
      threadId: 't1',
      userId: 'u1',
      command: 'bun test',
      label: 'Run the suite',
      pid: null,
      logPath: '/tmp/claude/tasks/b1.output',
      kind: 'agent_task',
      status: 'running',
    });
    expect(emitToUser.mock.calls[0][1]).toMatchObject({ type: 'job:created', threadId: 't1' });
  });

  test('a task announced twice is recorded once', async () => {
    await recordAgentTaskStarted('t1', 'u1', started);
    await recordAgentTaskStarted('t1', 'u1', started);
    expect(fakeJobs.insertJob).toHaveBeenCalledTimes(1);
  });

  test('its end is written to its job and emitted', async () => {
    await recordAgentTaskStarted('t1', 'u1', started);
    const id = insertedJob().id;
    await recordAgentTaskEnded('t1', {
      type: 'background_task_ended',
      taskId: 'b1',
      status: 'completed',
    });
    expect(fakeJobs.updateJob).toHaveBeenCalledWith(id, { status: 'exited' });
    expect(emitToUser.mock.calls.at(-1)?.[1]).toMatchObject({ type: 'job:exited' });
  });

  test('an end the job machine refuses (a cancel stands) is not emitted', async () => {
    await recordAgentTaskStarted('t1', 'u1', started);
    fakeJobs.updateJob.mockResolvedValue(false);
    emitToUser.mockClear();
    await recordAgentTaskEnded('t1', {
      type: 'background_task_ended',
      taskId: 'b1',
      status: 'failed',
    });
    expect(emitToUser).not.toHaveBeenCalled();
  });

  test('the end of the agent process kills the jobs of its thread only', async () => {
    await recordAgentTaskStarted('t1', 'u1', started);
    await recordAgentTaskStarted('t2', 'u1', { ...started, taskId: 'b2' });
    const [first, second] = fakeJobs.insertJob.mock.calls.map((call) => call[0].id);
    await endAgentTaskJobs('t1');
    expect(fakeJobs.updateJob).toHaveBeenCalledTimes(1);
    expect(fakeJobs.updateJob).toHaveBeenCalledWith(first, { status: 'killed' });
    expect(fakeJobs.updateJob).not.toHaveBeenCalledWith(second, expect.anything());
    // Already ended: a second end writes nothing.
    await endAgentTaskJobs('t1');
    expect(fakeJobs.updateJob).toHaveBeenCalledTimes(1);
  });

  test('stopping a job asks the agent to stop its task', async () => {
    await recordAgentTaskStarted('t1', 'u1', started);
    await stopAgentTask({ id: insertedJob().id });
    expect(stopTask).toHaveBeenCalledWith('t1', 'b1');
    // The task's own end, reported afterwards, does not overwrite the cancel.
    await recordAgentTaskEnded('t1', {
      type: 'background_task_ended',
      taskId: 'b1',
      status: 'killed',
    });
    expect(fakeJobs.updateJob).not.toHaveBeenCalled();
  });

  test('a task end maps to a job status', () => {
    expect(jobStatusOfTaskEnd('completed')).toBe('exited');
    expect(jobStatusOfTaskEnd('failed')).toBe('failed');
    expect(jobStatusOfTaskEnd('stopped')).toBe('killed');
    expect(jobStatusOfTaskEnd('killed')).toBe('killed');
  });
});
