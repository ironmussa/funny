import { describe, expect, test } from 'bun:test';

import { sandboxSetupSteps } from '@/hooks/use-sandbox-setup-steps';

const statuses = (steps: ReturnType<typeof sandboxSetupSteps>) => steps.map((s) => s.status);

describe('sandboxSetupSteps', () => {
  test('no sandbox row yet: no steps (the caller shows its waiting state)', () => {
    expect(sandboxSetupSteps(null)).toEqual([]);
  });

  test('marks earlier phases done and the current one running', () => {
    expect(statuses(sandboxSetupSteps({ state: 'connecting', error: null }))).toEqual([
      'completed',
      'completed',
      'running',
      'pending',
      'pending',
    ]);
    expect(statuses(sandboxSetupSteps({ state: 'bootstrapping', error: null }))[3]).toBe('running');
  });

  test('a sandbox in line says it waits for a machine', () => {
    for (const state of ['queued', 'stopped'] as const) {
      const steps = sandboxSetupSteps({ state, error: null });
      expect(steps[0]).toMatchObject({ status: 'running', label: 'Waiting for a free machine' });
    }
    expect(sandboxSetupSteps({ state: 'provisioning', error: null })[0].label).toBe(
      'Creating sandbox',
    );
  });

  test('a running sandbox is starting the agent', () => {
    expect(statuses(sandboxSetupSteps({ state: 'running', error: null }))).toEqual([
      'completed',
      'completed',
      'completed',
      'completed',
      'running',
    ]);
  });

  test('a thread that failed on a running sandbox fails the last step with its error', () => {
    const steps = sandboxSetupSteps({ state: 'running', error: 'message failed (500)' }, true);
    expect(statuses(steps)).toEqual(['completed', 'completed', 'completed', 'completed', 'failed']);
    expect(steps[4].error).toBe('message failed (500)');
  });

  test('a failed sandbox shows the error', () => {
    const steps = sandboxSetupSteps({ state: 'failed', error: 'clone failed' });
    expect(steps[0]).toMatchObject({ status: 'failed', error: 'clone failed' });
  });
});
