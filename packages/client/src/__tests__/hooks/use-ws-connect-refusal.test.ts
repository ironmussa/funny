import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { cleanup, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type Listener = (...args: unknown[]) => void;

/** A socket as socket.io-client leaves it: inactive once the server refused it. */
function createFakeSocket() {
  const listeners = new Map<string, Set<Listener>>();
  const socket = {
    connected: false,
    active: true,
    io: { engine: undefined, on: vi.fn(), off: vi.fn() },
    on: (event: string, listener: Listener) => {
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
      return socket;
    },
    once: () => socket,
    off: (event: string, listener: Listener) => {
      listeners.get(event)?.delete(listener);
      return socket;
    },
    emit: () => socket,
    connect: vi.fn(() => {
      socket.active = true;
      return socket;
    }),
    disconnect: vi.fn(() => {
      socket.active = false;
      return socket;
    }),
    trigger(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    fail(message: string, active: boolean) {
      socket.active = active;
      socket.trigger('connect_error', new Error(message));
    },
    refuse: (message: string) => socket.fail(message, false),
  };
  return socket;
}

const sockets: ReturnType<typeof createFakeSocket>[] = [];
mock.module('socket.io-client', () => ({
  io: () => {
    const socket = createFakeSocket();
    sockets.push(socket);
    return socket;
  },
}));

const warning = (() => vi.fn())();
mock.module('@/components/ui/toast', () => ({ toast: { warning } }));

const logout = (() => vi.fn())();

import { useWS } from '@/hooks/use-ws';
import { useAuthStore } from '@/stores/auth-store';

const realLogout = useAuthStore.getState().logout;

function openPage() {
  const page = renderHook(() => useWS(), { wrapper: MemoryRouter });
  return { page, socket: sockets.at(-1)! };
}

beforeEach(() => {
  vi.useFakeTimers();
  useAuthStore.setState({ logout });
});

afterEach(() => {
  cleanup();
  vi.advanceTimersByTime(1_000); // the deferred teardown
  vi.useRealTimers();
  useAuthStore.setState({ logout: realLogout });
  warning.mockClear();
  logout.mockClear();
});

describe('useWS when the server refuses the connection', () => {
  test('connects the same socket again after a temporary refusal, for as long as it lasts', () => {
    const { socket } = openPage();
    const opened = sockets.length;

    for (const [attempt, delay] of [2_000, 4_000, 8_000, 10_000, 10_000].entries()) {
      socket.refuse('Server shutting down');
      vi.advanceTimersByTime(delay - 1);
      expect(socket.connect).toHaveBeenCalledTimes(attempt);
      vi.advanceTimersByTime(1);
      expect(socket.connect).toHaveBeenCalledTimes(attempt + 1);
    }

    expect(sockets).toHaveLength(opened);
    expect(warning).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });

  test('starts from the first delay again once it connected', () => {
    const { socket } = openPage();
    socket.refuse('Server shutting down');
    vi.advanceTimersByTime(2_000);
    socket.trigger('connect');
    socket.trigger('disconnect', 'transport close');
    socket.connect.mockClear();

    socket.refuse('Server shutting down');
    vi.advanceTimersByTime(2_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  test('keeps one retry pending', () => {
    const { socket } = openPage();
    socket.refuse('Server shutting down');
    socket.refuse('Server shutting down');
    vi.advanceTimersByTime(60_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  test('never reopens a socket that was torn down', () => {
    const { page, socket } = openPage();
    socket.refuse('Server shutting down');
    page.unmount();
    vi.advanceTimersByTime(60_000);
    expect(socket.disconnect).toHaveBeenCalled();
    expect(socket.connect).not.toHaveBeenCalled();
  });

  test('leaves network errors to socket.io-client, and session refusals alone', () => {
    const { socket } = openPage();
    socket.fail('websocket error', true);
    for (const reason of ['No session cookie', 'Invalid session', 'Authentication failed']) {
      socket.refuse(reason);
    }
    vi.advanceTimersByTime(60_000);
    expect(socket.connect).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  test('tells the user once that this address is not allowed, and does not retry', () => {
    const { socket } = openPage();
    socket.refuse('Origin not allowed');
    socket.refuse('Origin not allowed');
    vi.advanceTimersByTime(60_000);

    expect(socket.connect).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledTimes(1);
    const [title, options] = warning.mock.calls[0];
    expect(title).toBe('Live updates are off');
    expect(options.description).toContain(location.origin);
    expect(options.duration).toBe(Infinity);
  });
});
