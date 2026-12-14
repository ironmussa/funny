import { describe, expect, test } from 'bun:test';

import type { CICheck } from '@funny/shared';

import { liveCiChip } from '@/components/factory-board/run-ci-live';

// SAFETY: the chip only calls `t(key, fallback, values)`; this one fills the fallback.
const t = ((_key: string, fallback: string, values: Record<string, unknown> = {}) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name]))) as any;

function check(
  name: string,
  status: CICheck['status'],
  conclusion: CICheck['conclusion'],
): CICheck {
  return {
    id: name.length,
    name,
    status,
    conclusion,
    html_url: null,
    started_at: null,
    completed_at: null,
    app_name: null,
  };
}

describe('liveCiChip', () => {
  test('nothing to show while the pull request has no checks', () => {
    expect(
      liveCiChip(t, { checks: [], checks_passed: 0, checks_failed: 0, checks_pending: 0 }),
    ).toBeNull();
  });

  test('counts the passed checks while others run', () => {
    const chip = liveCiChip(t, {
      checks: [check('lint', 'completed', 'success'), check('test', 'in_progress', null)],
      checks_passed: 1,
      checks_failed: 0,
      checks_pending: 1,
    });
    expect(chip).toMatchObject({ label: 'CI 1/2', tone: 'info' });
    expect(chip?.detail).toBe('◌ test\n✓ lint');
  });

  test('turns red as soon as one check fails, failed checks first', () => {
    const chip = liveCiChip(t, {
      checks: [
        check('lint', 'completed', 'success'),
        check('build', 'in_progress', null),
        check('test', 'completed', 'failure'),
      ],
      checks_passed: 1,
      checks_failed: 1,
      checks_pending: 1,
    });
    expect(chip).toMatchObject({ label: 'CI 1/3 · 1 failed', tone: 'danger' });
    expect(chip?.detail.split('\n')[0]).toBe('✗ test');
  });

  test('green when every check passed', () => {
    const chip = liveCiChip(t, {
      checks: [check('lint', 'completed', 'success')],
      checks_passed: 1,
      checks_failed: 0,
      checks_pending: 0,
    });
    expect(chip?.tone).toBe('success');
  });
});
