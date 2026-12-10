import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import type { ProfileResponse } from '@funny/shared/contracts/profile';

import { startSessionDataPrefetch } from '@/platform/prefetch-session-data';
import { useAuthStore } from '@/stores/auth-store';

const initialAuth = useAuthStore.getState();

function deps(setupCompleted = true) {
  return {
    loadProfile: vi.fn(() => Promise.resolve({} as ProfileResponse)),
    loadProjects: vi.fn(() => Promise.resolve()),
    setupCompleted: () => setupCompleted,
  };
}

/** A stand-in for `initialize()`: loading, then the session's answer. */
function answerSession(isAuthenticated: boolean) {
  return vi.fn(async () => {
    useAuthStore.setState({ isLoading: true });
    await Promise.resolve();
    useAuthStore.setState({ isLoading: false, isAuthenticated });
  });
}

beforeEach(() => {
  useAuthStore.setState({ ...initialAuth, isLoading: true, isAuthenticated: false });
});

afterEach(() => {
  useAuthStore.setState(initialAuth, true);
});

describe('session data prefetch', () => {
  test('asks for the session at once and the profile and projects when it answers', async () => {
    const initialize = answerSession(true);
    useAuthStore.setState({ initialize });
    const d = deps();

    startSessionDataPrefetch(d);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(d.loadProfile).not.toHaveBeenCalled();

    await initialize.mock.results[0]!.value;
    expect(d.loadProfile).toHaveBeenCalledTimes(1);
    expect(d.loadProjects).toHaveBeenCalledTimes(1);
  });

  test('skips the project list before setup is completed', async () => {
    const initialize = answerSession(true);
    useAuthStore.setState({ initialize });
    const d = deps(false);

    startSessionDataPrefetch(d);
    await initialize.mock.results[0]!.value;
    expect(d.loadProfile).toHaveBeenCalledTimes(1);
    expect(d.loadProjects).not.toHaveBeenCalled();
  });

  test('fetches nothing without a session, and only once', async () => {
    const initialize = answerSession(false);
    useAuthStore.setState({ initialize });
    const d = deps();

    startSessionDataPrefetch(d);
    await initialize.mock.results[0]!.value;
    expect(d.loadProfile).not.toHaveBeenCalled();

    // A later login is AuthGate's to handle, not the startup prefetch's.
    useAuthStore.setState({ isAuthenticated: true });
    expect(d.loadProfile).not.toHaveBeenCalled();
  });

  test('a failed profile does not surface as an unhandled rejection', async () => {
    const initialize = answerSession(true);
    useAuthStore.setState({ initialize });
    const d = {
      ...deps(),
      loadProfile: vi.fn((): Promise<ProfileResponse> => Promise.reject(new Error('401'))),
    };

    startSessionDataPrefetch(d);
    await initialize.mock.results[0]!.value;
    await Promise.resolve();
    expect(d.loadProfile).toHaveBeenCalledTimes(1);
  });
});
