import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { advanceTimersByTimeAsync } from '@funny/test-kit';
import { act, renderHook } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import {
  useThreadContentSearch,
  useThreadContentSearchState,
} from '@/hooks/use-thread-content-search';

const searchThreadContent = vi.fn();
mock.module('@/lib/api', () => ({ api: { searchThreadContent } }));

beforeEach(() => {
  vi.useFakeTimers();
  searchThreadContent.mockImplementation((q: string) =>
    okAsync({ threadIds: [`t-${q}`], snippets: { [`t-${q}`]: `about ${q}` } }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const render = (search: string) =>
  renderHook(({ q }) => useThreadContentSearch(q, null, false), { initialProps: { q: search } });

describe('useThreadContentSearch', () => {
  test('a cached search shows its matches at once, without asking the server again', async () => {
    const view = render('alpha');
    await act(async () => advanceTimersByTimeAsync(300));
    expect([...view.result.current.keys()]).toEqual(['t-alpha']);

    view.rerender({ q: 'beta' });
    await act(async () => advanceTimersByTimeAsync(300));
    expect([...view.result.current.keys()]).toEqual(['t-beta']);

    view.rerender({ q: 'alpha' });
    expect([...view.result.current.keys()]).toEqual(['t-alpha']);
    await act(async () => advanceTimersByTimeAsync(300));
    expect(searchThreadContent).toHaveBeenCalledTimes(2);
  });

  test('clearing the search clears the matches in the same render', async () => {
    const view = render('alpha');
    await act(async () => advanceTimersByTimeAsync(300));
    expect(view.result.current.size).toBe(1);

    view.rerender({ q: '  ' });
    expect(view.result.current.size).toBe(0);
  });

  test('an uncached search keeps the previous matches until the server answers', async () => {
    const view = render('alpha');
    await act(async () => advanceTimersByTimeAsync(300));
    view.rerender({ q: 'gamma' });
    expect([...view.result.current.keys()]).toEqual(['t-alpha']);
    await act(async () => advanceTimersByTimeAsync(300));
    expect([...view.result.current.keys()]).toEqual(['t-gamma']);
  });
});

describe('useThreadContentSearchState', () => {
  test('searching while the server has not answered, then not', async () => {
    const view = renderHook(({ q }) => useThreadContentSearchState(q, null, false), {
      initialProps: { q: 'alpha' },
    });
    expect(view.result.current.searching).toBe(true);
    await act(async () => advanceTimersByTimeAsync(300));
    expect(view.result.current.searching).toBe(false);

    view.rerender({ q: '' });
    expect(view.result.current.searching).toBe(false);
  });

  test('a search the text moved past is cancelled, and its late answer is dropped', async () => {
    let answerAlpha!: (value: { threadIds: string[]; snippets: Record<string, string> }) => void;
    const signals: AbortSignal[] = [];
    searchThreadContent.mockImplementation(
      (q: string, _pid: unknown, _cs: unknown, signal: AbortSignal) => {
        signals.push(signal);
        if (q !== 'alpha') {
          return okAsync({ threadIds: [`t-${q}`], snippets: { [`t-${q}`]: `about ${q}` } });
        }
        return ResultAsync.fromSafePromise(
          new Promise<{ threadIds: string[]; snippets: Record<string, string> }>((resolve) => {
            answerAlpha = resolve;
          }),
        );
      },
    );
    const view = renderHook(({ q }) => useThreadContentSearchState(q, null, false), {
      initialProps: { q: 'alpha' },
    });
    await act(async () => advanceTimersByTimeAsync(300));
    view.rerender({ q: 'beta' });
    expect(signals[0]!.aborted).toBe(true);

    await act(async () => advanceTimersByTimeAsync(300));
    expect([...view.result.current.contentMatches.keys()]).toEqual(['t-beta']);
    await act(async () => {
      answerAlpha({ threadIds: ['t-alpha'], snippets: {} });
    });
    expect([...view.result.current.contentMatches.keys()]).toEqual(['t-beta']);
  });

  test('a failed search stops searching', async () => {
    searchThreadContent.mockImplementation(() => errAsync(new Error('down')));
    const view = renderHook(() => useThreadContentSearchState('alpha', null, false));
    await act(async () => advanceTimersByTimeAsync(300));
    expect(view.result.current.searching).toBe(false);
  });
});
