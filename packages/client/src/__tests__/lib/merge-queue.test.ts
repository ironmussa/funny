import { describe, expect, test } from 'bun:test';

import { checkCounts, etaLabel, queueCheckIcon, rollupIcon } from '@/lib/merge-queue';

describe('etaLabel', () => {
  test('rounds GitHub’s seconds to minutes and hours', () => {
    expect(etaLabel(null)).toBeNull();
    expect(etaLabel(20)).toBe('<1m');
    expect(etaLabel(600)).toBe('~10m');
    expect(etaLabel(3900)).toBe('~1h 5m');
  });
});

describe('queue check icons', () => {
  test('pending and expected are running; error is a failure; others are conclusions', () => {
    expect(queueCheckIcon({ state: 'pending' })).toEqual({
      status: 'in_progress',
      conclusion: null,
    });
    expect(queueCheckIcon({ state: 'expected' }).status).toBe('in_progress');
    expect(queueCheckIcon({ state: 'error' })).toEqual({
      status: 'completed',
      conclusion: 'failure',
    });
    expect(queueCheckIcon({ state: 'skipped' })).toEqual({
      status: 'completed',
      conclusion: 'skipped',
    });
  });

  test('an entry without checks is queued', () => {
    expect(rollupIcon(null)).toEqual({ status: 'queued', conclusion: null });
    expect(rollupIcon('success').conclusion).toBe('success');
  });
});

describe('checkCounts', () => {
  test('counts passed, failed and still running checks', () => {
    const counts = checkCounts([
      { name: 'a', state: 'success', url: null },
      { name: 'b', state: 'skipped', url: null },
      { name: 'c', state: 'failure', url: null },
      { name: 'd', state: 'error', url: null },
      { name: 'e', state: 'pending', url: null },
    ]);
    expect(counts).toEqual({ passed: 2, failed: 2, pending: 1 });
  });
});
