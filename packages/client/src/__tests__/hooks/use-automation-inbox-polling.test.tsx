import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import { ResultAsync } from 'neverthrow';

const mockLoadInbox = (() => vi.fn())();

mock.module('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: { isAuthenticated: boolean }) => unknown) =>
    selector({ isAuthenticated: true }),
}));

mock.module('@/data/automations/loaders', () => ({ loadInbox: mockLoadInbox }));

import {
  INBOX_POLL_MS,
  INBOX_REFRESH_ON_SHOW_MS,
  useAutomationInboxPolling,
} from '@/hooks/use-automation-inbox-polling';

/** Show or hide the tab, as the browser reports it. */
function setTabVisible(visible: boolean) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden'),
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

const loaded = () => ResultAsync.fromSafePromise(Promise.resolve(null));
/** Let the in-flight load settle so the hook schedules its next poll. */
const settle = () => act(async () => void (await Promise.resolve()));

describe('useAutomationInboxPolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockLoadInbox.mockReset();
  });

  afterEach(() => {
    setTabVisible(true);
    vi.useRealTimers();
  });

  test('reads the inbox on mount, then every five minutes, not every minute', async () => {
    mockLoadInbox.mockImplementation(loaded);
    const { unmount } = renderHook(() => useAutomationInboxPolling());
    await settle();
    expect(mockLoadInbox).toHaveBeenCalledTimes(1);

    await act(async () => void vi.advanceTimersByTime(INBOX_POLL_MS - 1));
    expect(mockLoadInbox).toHaveBeenCalledTimes(1);
    await act(async () => void vi.advanceTimersByTime(1));
    expect(mockLoadInbox).toHaveBeenCalledTimes(2);
    unmount();
  });

  test('a hidden tab does not poll, and reads at once when shown again', async () => {
    mockLoadInbox.mockImplementation(loaded);
    const { unmount } = renderHook(() => useAutomationInboxPolling());
    await settle();

    setTabVisible(false);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => void vi.advanceTimersByTime(INBOX_POLL_MS * 3));
    expect(mockLoadInbox).toHaveBeenCalledTimes(1);

    setTabVisible(true);
    expect(mockLoadInbox).toHaveBeenCalledTimes(2);
    unmount();
  });

  test('a tab shown again soon after a read waits for the next poll', async () => {
    mockLoadInbox.mockImplementation(loaded);
    const { unmount } = renderHook(() => useAutomationInboxPolling());
    await settle();

    setTabVisible(false);
    await act(async () => void vi.advanceTimersByTime(INBOX_REFRESH_ON_SHOW_MS - 1));
    setTabVisible(true);
    expect(mockLoadInbox).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
  });

  test('does not schedule another poll when an in-flight request resolves after unmount', async () => {
    let resolveLoad!: () => void;
    const load = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    mockLoadInbox.mockReturnValue(ResultAsync.fromSafePromise(load));

    const { unmount } = renderHook(() => useAutomationInboxPolling());
    expect(mockLoadInbox).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      resolveLoad();
      await load;
    });

    expect(vi.getTimerCount()).toBe(0);
  });
});
