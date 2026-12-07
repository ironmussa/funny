import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: translate }),
}));

function translate(key: string, opts?: { count?: number }) {
  return opts?.count === undefined ? key : `${key}:${opts.count}`;
}

const { useTimeAgo } = await import('@/hooks/use-time-ago');

describe('useTimeAgo', () => {
  let currentNow: number;
  const start = new Date('2026-01-01T12:00:00.000Z').getTime();

  function passMinutes(minutes: number) {
    act(() => {
      for (let i = 0; i < minutes; i++) {
        currentNow += 60_000;
        vi.advanceTimersByTime(60_000);
      }
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    currentNow = start;
    vi.spyOn(Date, 'now').mockImplementation(() => currentNow);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('a recent label follows the clock', () => {
    const hook = renderHook(() => useTimeAgo(new Date(start - 5 * 60_000).toISOString()));

    expect(hook.result.current).toBe('time.minutes:5');
    passMinutes(1);
    expect(hook.result.current).toBe('time.minutes:6');
    hook.unmount();
  });

  // The regression: every card of a long thread rendered every minute.
  test('a label that reads the same does not render its component again', () => {
    let renders = 0;
    const hook = renderHook(() => {
      renders++;
      return useTimeAgo(new Date(start - 3 * 60 * 60_000).toISOString());
    });

    expect(hook.result.current).toBe('time.hours:3');
    const afterMount = renders;

    passMinutes(59);
    expect(hook.result.current).toBe('time.hours:3');
    expect(renders).toBe(afterMount);

    passMinutes(1);
    expect(hook.result.current).toBe('time.hours:4');
    expect(renders).toBe(afterMount + 1);
    hook.unmount();
  });

  test('no timestamp gives no label', () => {
    const hook = renderHook(() => useTimeAgo(undefined));

    expect(hook.result.current).toBeNull();
    hook.unmount();
  });
});
