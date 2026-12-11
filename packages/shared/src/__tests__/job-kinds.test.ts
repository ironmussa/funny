import { describe, expect, test } from 'bun:test';

import { isAgentTaskJob, jobHoldsThread } from '../job-kinds.js';

describe('jobHoldsThread', () => {
  test('a running command holds its thread, also one written before job kinds', () => {
    expect(jobHoldsThread({ kind: 'command', status: 'running' })).toBe(true);
    expect(jobHoldsThread({ status: 'running' })).toBe(true);
  });

  test('a service and an agent task never do, nor a job that ended', () => {
    expect(jobHoldsThread({ kind: 'service', status: 'running' })).toBe(false);
    expect(jobHoldsThread({ kind: 'agent_task', status: 'running' })).toBe(false);
    expect(jobHoldsThread({ kind: 'command', status: 'exited' })).toBe(false);
  });

  test('isAgentTaskJob names the agent CLI tasks only', () => {
    expect(isAgentTaskJob({ kind: 'agent_task' })).toBe(true);
    expect(isAgentTaskJob({ kind: 'command' })).toBe(false);
    expect(isAgentTaskJob({})).toBe(false);
  });
});
