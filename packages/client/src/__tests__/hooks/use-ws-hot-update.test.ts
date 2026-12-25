import { afterEach, describe, expect, mock, test, vi } from 'bun:test';

import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/** A socket that is connected from the start and records what it is asked to do. */
function createFakeSocket() {
  const socket = {
    connected: true,
    io: { engine: undefined, on: vi.fn(), off: vi.fn() },
    on: vi.fn(() => socket),
    once: vi.fn(() => socket),
    off: vi.fn(() => socket),
    emit: vi.fn(() => socket),
    disconnect: vi.fn(() => {
      socket.connected = false;
      return socket;
    }),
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

const { sendBrowserSessionRealtime } = await import('@/lib/realtime/browser-session-realtime');

/** Vite's hot update runs another copy of the module, which shares its imports. */
async function loadCopy(copy: string): Promise<typeof import('@/hooks/use-ws')> {
  return import(`../../hooks/use-ws.ts?copy=${copy}`);
}

afterEach(cleanup);

describe('useWS across a hot update', () => {
  test('the old copy closing late leaves the browser link of the new one', async () => {
    const before = await loadCopy('before');
    const after = await loadCopy('after');

    const oldHook = renderHook(() => before.useWS(), { wrapper: MemoryRouter });
    const newHook = renderHook(() => after.useWS(), { wrapper: MemoryRouter });
    expect(sockets).toHaveLength(2);
    const [oldSocket, newSocket] = sockets;

    oldHook.unmount();
    await waitFor(() => expect(oldSocket.disconnect).toHaveBeenCalled());

    newSocket.emit.mockClear();
    expect(sendBrowserSessionRealtime('session', { case: 'heartbeat' })).toBe(true);
    expect(newSocket.emit).toHaveBeenCalledTimes(1);

    // The last copy to close takes its own link with it.
    newHook.unmount();
    await waitFor(() => expect(newSocket.disconnect).toHaveBeenCalled());
    newSocket.connected = true;
    expect(sendBrowserSessionRealtime('session', { case: 'heartbeat' })).toBe(false);
  });
});
