// Regression: a tab left open asked `runners.list` every 15 s for the whole
// session (about 320 requests an hour with two tabs), although the poll only
// exists so the "connect a runner" onboarding clears itself. With a runner
// there is nothing to clear, so the poll stops.
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const getMyRunners = vi.fn();

mock.module('@/lib/api', () => ({ api: { getMyRunners: () => getMyRunners() } }));

const { useRunnerStatus } = await import('@/hooks/use-runner-status');

const POLL_MS = 20;

const runners = (count: number) =>
  okAsync({ runners: Array.from({ length: count }, (_, i) => ({ id: `r${i}` })) });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  getMyRunners.mockReset();
});

describe('useRunnerStatus', () => {
  test('stops polling once the user has a runner', async () => {
    getMyRunners.mockImplementation(() => runners(1));
    const { result, unmount } = renderHook(() => useRunnerStatus(POLL_MS));

    await waitFor(() => expect(result.current.hasRunner).toBe(true));
    const callsWhenOnline = getMyRunners.mock.calls.length;
    await wait(POLL_MS * 6);

    expect(getMyRunners).toHaveBeenCalledTimes(callsWhenOnline);
    unmount();
  });

  test('keeps polling while there is none, and stops when one comes online', async () => {
    getMyRunners.mockImplementation(() => runners(0));
    const { result, unmount } = renderHook(() => useRunnerStatus(POLL_MS));

    await waitFor(() => expect(result.current.hasRunner).toBe(false));
    await waitFor(() => expect(getMyRunners.mock.calls.length).toBeGreaterThanOrEqual(3));

    getMyRunners.mockImplementation(() => runners(1));
    await waitFor(() => expect(result.current.hasRunner).toBe(true));
    const callsWhenOnline = getMyRunners.mock.calls.length;
    await wait(POLL_MS * 6);

    expect(getMyRunners).toHaveBeenCalledTimes(callsWhenOnline);
    unmount();
  });
});
