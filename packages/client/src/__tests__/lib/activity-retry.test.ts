import { describe, expect, test } from 'bun:test';

import { buildActivity } from '@/data/activities/testing';
import { canRestoreActivity, cloneToRetry } from '@/lib/activity-retry';

describe('activity retry', () => {
  test('a clone that did not finish gives back the values of its form', () => {
    const input = {
      cloneUrl: 'https://github.com/acme/w.git',
      destinationPath: '/code',
      name: 'w',
    };
    expect(cloneToRetry(buildActivity({ status: 'failed', input }))).toEqual(input);
    expect(cloneToRetry(buildActivity({ status: 'interrupted', input }))).toEqual(input);
  });

  test('a clone at work or done has no retry, nor has a kind without a form', () => {
    expect(cloneToRetry(buildActivity({ status: 'running' }))).toBeNull();
    expect(cloneToRetry(buildActivity({ status: 'succeeded' }))).toBeNull();
    for (const kind of ['git.workflow', 'automation.unscheduled', 'sandbox.stop', 'unknown']) {
      expect(cloneToRetry(buildActivity({ kind, status: 'failed' }))).toBeNull();
    }
  });

  test('restore is offered for a recent succeeded activity with a snapshot only', () => {
    const now = Date.parse('2026-11-22T12:00:00.000Z');
    const base = {
      kind: 'git.destructive',
      status: 'succeeded' as const,
      resultRef: { snapshot: 'refs/funny/undo/a1' },
      endedAt: '2026-11-21T12:00:00.000Z',
      input: { action: 'discard' },
    };
    expect(canRestoreActivity(buildActivity(base), now)).toBe(true);
    expect(canRestoreActivity(buildActivity({ ...base, resultRef: null }), now)).toBe(false);
    expect(canRestoreActivity(buildActivity({ ...base, status: 'failed' }), now)).toBe(false);
    expect(
      canRestoreActivity(buildActivity({ ...base, endedAt: '2026-10-01T12:00:00.000Z' }), now),
    ).toBe(false);
  });
});
