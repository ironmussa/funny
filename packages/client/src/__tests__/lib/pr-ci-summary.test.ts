import { describe, expect, test } from 'bun:test';

import type { CICheck } from '@funny/shared';

import { prCiSummary } from '@/components/pull-requests/pr-ci-summary';

const check = (
  name: string,
  status: CICheck['status'],
  conclusion: CICheck['conclusion'] = null,
): CICheck => ({
  id: name.length,
  name,
  status,
  conclusion,
  html_url: null,
  started_at: null,
  completed_at: null,
  app_name: null,
});

describe('prCiSummary', () => {
  test('no checks: nothing to show', () => {
    expect(prCiSummary({ checks: [] })).toBeNull();
  });

  test('counts done, running and queued checks while CI runs', () => {
    const summary = prCiSummary({
      checks: [
        check('lint', 'completed', 'success'),
        check('build', 'in_progress'),
        check('e2e', 'queued'),
        check('unit', 'queued'),
      ],
    });
    expect(summary).toMatchObject({
      state: 'running',
      total: 4,
      done: 1,
      passed: 1,
      failed: 0,
      running: 1,
      queued: 2,
    });
  });

  test('one failure makes it failed even while others run, and lists it first', () => {
    const summary = prCiSummary({
      checks: [
        check('build', 'in_progress'),
        check('lint', 'completed', 'success'),
        check('unit', 'completed', 'failure'),
      ],
    });
    expect(summary?.state).toBe('failed');
    expect(summary?.done).toBe(2);
    expect(summary?.checks.map((c) => `${c.state}:${c.name}`)).toEqual([
      'failed:unit',
      'running:build',
      'passed:lint',
    ]);
  });

  test('skipped and neutral checks count as passed', () => {
    const summary = prCiSummary({
      checks: [check('a', 'completed', 'skipped'), check('b', 'completed', 'neutral')],
    });
    expect(summary).toMatchObject({
      state: 'passed',
      done: 2,
      passed: 2,
      skipped: 1,
      neutral: 1,
      failed: 0,
    });
  });
});
