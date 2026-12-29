import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import { renderHook } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import { buildThread } from '@/data/threads/testing';
import { EVERY_GIT_HISTORY, notifyGitHistoryChanged } from '@/lib/git-history-invalidation';
import { useAuthStore } from '@/stores/auth-store';
import { useReviewPaneStore } from '@/stores/review-pane-store';

const followCheckout = vi.fn();
const fetchForThread = vi.fn();
let status: { worktreeMissing?: boolean } | undefined;

mock.module('@/lib/api/git', () => ({ gitApi: { followCheckout } }));
mock.module('@/data/git/actions', () => ({ fetchForThread, fetchProjectStatus: vi.fn() }));
mock.module('@/data/git/hooks', () => ({ useOpenThreadGitStatus: () => status }));

const { FOLLOW_RENEW_MS, useFollowOpenCheckout } = await import('@/hooks/use-follow-open-checkout');

function thread(overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id: 't1',
    projectId: 'p1',
    userId: 'me',
    mode: 'local',
    status: 'completed',
    ...overrides,
  });
}

function setVisibility(value: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

const requests = () => followCheckout.mock.calls.map(([id, , open]) => [id, open]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  followCheckout.mockImplementation(() => okAsync({ followed: true, files: true }));
  status = undefined;
  // SAFETY: the hook reads the user's id only.
  useAuthStore.setState({ user: { id: 'me' } as never });
});

afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
  useAuthStore.setState({ user: null });
});

describe('useFollowOpenCheckout', () => {
  test('an idle thread on screen is followed, renewed and released by one viewer', () => {
    const { unmount } = renderHook(() => useFollowOpenCheckout(thread()));
    expect(requests()).toEqual([['t1', true]]);

    vi.advanceTimersByTime(FOLLOW_RENEW_MS);
    unmount();
    vi.advanceTimersByTime(FOLLOW_RENEW_MS);

    expect(requests()).toEqual([
      ['t1', true],
      ['t1', true],
      ['t1', false],
    ]);
    expect(new Set(followCheckout.mock.calls.map(([, viewer]) => viewer)).size).toBe(1);
  });

  test('a hidden tab stops renewing, and renews at once when it is shown', () => {
    renderHook(() => useFollowOpenCheckout(thread()));
    setVisibility('hidden');
    vi.advanceTimersByTime(FOLLOW_RENEW_MS * 3);
    expect(followCheckout).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    expect(followCheckout).toHaveBeenCalledTimes(2);
  });

  test('switching threads releases the first one', () => {
    const { rerender } = renderHook(({ t }: { t: Thread }) => useFollowOpenCheckout(t), {
      initialProps: { t: thread() },
    });
    rerender({ t: thread({ id: 't2' }) });
    expect(requests()).toEqual([
      ['t1', true],
      ['t1', false],
      ['t2', true],
    ]);
  });

  test('a reconnect renews the lease and reads what changed meanwhile', () => {
    renderHook(() => useFollowOpenCheckout(thread()));
    const before = useReviewPaneStore.getState().dirtySignal;

    notifyGitHistoryChanged('p1');
    expect(followCheckout).toHaveBeenCalledTimes(1);

    notifyGitHistoryChanged(EVERY_GIT_HISTORY);
    expect(followCheckout).toHaveBeenCalledTimes(2);
    expect(fetchForThread).toHaveBeenCalledWith('t1', true);
    expect(useReviewPaneStore.getState().dirtySignal).toBe(before + 1);
  });

  test('a thread whose worktree the runner says is gone is not asked about again', async () => {
    // Regression: two threads repeated the same 409 every 30 s for two hours.
    const refusal = errAsync({ type: 'CONFLICT', message: 'gone', code: 'worktree-missing' });
    followCheckout.mockImplementation(() => refusal);
    const { unmount } = renderHook(() =>
      useFollowOpenCheckout(thread({ mode: 'worktree', worktreePath: '/w' })),
    );
    await refusal;
    await Promise.resolve();
    // The status is asked, so that the views learn it too.
    expect(fetchForThread).toHaveBeenCalledWith('t1', true);

    vi.advanceTimersByTime(FOLLOW_RENEW_MS * 3);
    expect(requests()).toEqual([['t1', true]]);

    // The runner came back: it may answer something else.
    notifyGitHistoryChanged(EVERY_GIT_HISTORY);
    expect(requests()).toHaveLength(2);
    await refusal;
    await Promise.resolve();
    unmount();
    expect(requests()).toHaveLength(2);
  });

  test('any other failure is tried again', async () => {
    const refusal = errAsync({ type: 'INTERNAL', message: 'runner offline' });
    followCheckout.mockImplementation(() => refusal);
    renderHook(() => useFollowOpenCheckout(thread()));
    await refusal;
    await Promise.resolve();
    vi.advanceTimersByTime(FOLLOW_RENEW_MS);
    expect(followCheckout).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['shared by someone else', { userId: 'other' }],
    ['scratch', { isScratch: true, projectId: '' }],
    ['in a sandbox', { runtime: 'sandbox' }],
    ['whose worktree is being prepared', { mode: 'worktree' }],
  ] satisfies [string, Partial<Thread>][])('a thread %s is not followed', (_name, overrides) => {
    renderHook(() => useFollowOpenCheckout(thread(overrides)));
    expect(followCheckout).not.toHaveBeenCalled();
  });

  test('a thread whose worktree is gone is not followed', () => {
    status = { worktreeMissing: true };
    renderHook(() => useFollowOpenCheckout(thread({ mode: 'worktree', worktreePath: '/w' })));
    expect(followCheckout).not.toHaveBeenCalled();
  });
});
