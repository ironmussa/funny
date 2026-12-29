import { describe, expect, test } from 'bun:test';

import { reloadWhenDevServerReturns } from '@/lib/dev-server-reconnect';

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setup(probe: () => Promise<boolean>) {
  const listeners = new Set<() => void>();
  const state = { visible: true, reloads: 0, probes: 0 };
  const stop = reloadWhenDevServerReturns(
    {
      on: (_event, callback) => void listeners.add(callback),
      off: (_event, callback) => void listeners.delete(callback),
    },
    {
      probe: () => {
        state.probes++;
        return probe();
      },
      reload: () => {
        state.reloads++;
      },
      isVisible: () => state.visible,
      retryMs: 5,
      probeTimeoutMs: 10,
    },
  );
  const disconnect = () => listeners.forEach((listener) => listener());
  return { state, stop, disconnect };
}

describe('reloadWhenDevServerReturns', () => {
  test('a probe that never settles does not keep the page on its old modules', async () => {
    let calls = 0;
    const { state, stop, disconnect } = setup(() =>
      ++calls === 1 ? new Promise(() => {}) : Promise.resolve(true),
    );
    disconnect();
    await sleep(80);
    stop();

    expect(state.reloads).toBe(1);
  });

  test('retries while the server refuses, and reloads once', async () => {
    let calls = 0;
    const { state, stop, disconnect } = setup(() =>
      ++calls < 3 ? Promise.reject(new Error('refused')) : Promise.resolve(true),
    );
    disconnect();
    disconnect();
    await sleep(80);
    stop();

    expect(state.probes).toBe(3);
    expect(state.reloads).toBe(1);
  });

  test('a hidden page waits until it is shown', async () => {
    const { state, stop, disconnect } = setup(() => Promise.resolve(true));
    state.visible = false;
    disconnect();
    await sleep(40);
    expect(state.probes).toBe(0);

    state.visible = true;
    await sleep(40);
    stop();
    expect(state.reloads).toBe(1);
  });

  test('does nothing while connected, or once stopped', async () => {
    const { state, stop, disconnect } = setup(() => Promise.resolve(true));
    await sleep(20);
    disconnect();
    stop();
    await sleep(40);

    expect(state.probes).toBe(0);
    expect(state.reloads).toBe(0);
  });
});
