import { beforeEach, describe, expect, mock, test } from 'bun:test';

const state = { starting: false, running: false, status: 'pending' };

mock.module('../../services/agent-runner-control.js', () => ({
  isAgentRunning: () => state.running,
  isAgentStarting: () => state.starting,
}));
mock.module('../../services/thread-manager.js', () => ({
  getThread: async () => ({ id: 't1', status: state.status }),
}));

const { waitForAgentCompletionPoll } =
  await import('../../services/git-pipelines/agent-completion.js');

/** Whether the wait is still pending after `ms`. */
const pendingAfter = (wait: Promise<void>, ms: number) =>
  Promise.race([wait.then(() => false), Bun.sleep(ms).then(() => true)]);

describe('waitForAgentCompletionPoll', () => {
  beforeEach(() => Object.assign(state, { starting: false, running: false, status: 'pending' }));

  test('waits for an agent whose process is not spawned yet, then for its run', async () => {
    state.starting = true;
    const wait = waitForAgentCompletionPoll('t1');
    expect(await pendingAfter(wait, 50)).toBe(true);

    Object.assign(state, { starting: false, running: true });
    expect(await pendingAfter(wait, 1200)).toBe(true);

    // A run that failed is the caller's to judge, as before.
    Object.assign(state, { running: false, status: 'failed' });
    await expect(wait).resolves.toBeUndefined();
  });

  test('fails when the agent never ran because its start failed', async () => {
    state.starting = true;
    const wait = waitForAgentCompletionPoll('t1');
    Object.assign(state, { starting: false, status: 'failed' });
    await expect(wait).rejects.toThrow('could not start');
  });
});
