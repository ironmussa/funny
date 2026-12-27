/**
 * `ChromeSession`'s screencast on a CDP session that, like Chromium's, refuses
 * a second `Page.startScreencast` while one runs.
 */

import { describe, expect, test, mock } from 'bun:test';

const mocks = (() => {
  const state = {
    active: null as Record<string, unknown> | null,
    onFrame: null as ((frame: Record<string, unknown>) => void) | null,
    /** Frames Chromium sends as soon as the screencast starts. */
    framesOnStart: 0,
    acks: [] as Array<{ sessionId: number; at: number }>,
  };
  const page = {
    enable: () => Promise.resolve(),
    getResourceTree: () => Promise.resolve({ frameTree: { resources: [] } }),
    screencastFrame: (listener: (frame: Record<string, unknown>) => void) => {
      state.onFrame = listener;
    },
    screencastFrameAck: ({ sessionId }: { sessionId: number }) => {
      state.acks.push({ sessionId, at: Date.now() });
      return Promise.resolve();
    },
    async startScreencast(params: Record<string, unknown>) {
      await Bun.sleep(5);
      if (state.active) throw new Error('Screencast is already active');
      state.active = params;
      for (let i = 1; i <= state.framesOnStart; i++) {
        state.onFrame?.({ data: 'jpeg', metadata: {}, sessionId: i });
      }
    },
    async stopScreencast() {
      await Bun.sleep(5);
      state.active = null;
    },
  };
  const stubDomain = new Proxy({}, { get: () => () => Promise.resolve({}) });
  const client = new Proxy(
    { on: () => {} },
    {
      get: (target, key) => {
        if (key === 'on') return target.on;
        if (key === 'Page')
          return new Proxy(page, { get: (p, k) => (p as never)[k] ?? (() => Promise.resolve({})) });
        return stubDomain;
      },
    },
  );
  const CDP = Object.assign(() => Promise.resolve(client), {
    List: () => Promise.resolve([{ id: 'tab', type: 'page', webSocketDebuggerUrl: 'ws://tab' }]),
  });
  return { CDP, state };
})();

mock.module('chrome-remote-interface', () => ({ default: mocks.CDP }));

import { ChromeSession } from '../chrome/chrome-session.js';

describe('ChromeSession screencast', () => {
  test('receives the frames sent as the screencast starts', async () => {
    mocks.state.active = null;
    mocks.state.framesOnStart = 1;
    const session = new ChromeSession({ targetId: 'tab' });
    let frames = 0;
    session.on('frame', () => frames++);
    await session.connect();
    expect(frames).toBe(1);
    mocks.state.framesOnStart = 0;
  });

  test('regression: overlapping setScreencast calls all apply, the last one wins', async () => {
    mocks.state.active = null;
    const session = new ChromeSession({ targetId: 'tab' });
    await session.connect();

    const [first, second] = await Promise.all([
      session.setScreencast({ maxWidth: 400 }),
      session.setScreencast({ maxWidth: 1280 }),
    ]);

    expect(first.isOk()).toBe(true);
    expect(second.isOk()).toBe(true);
    expect(mocks.state.active).toMatchObject({ maxWidth: 1280 });
  });

  test('paces CDP screencastFrameAck to maxFps while emitting frames immediately', async () => {
    mocks.state.active = null;
    mocks.state.acks = [];
    const session = new ChromeSession({ targetId: 'tab', maxFps: 20 });
    const received: number[] = [];
    session.on('frame', (frame: { sessionId: number }) => received.push(frame.sessionId));
    await session.connect();

    // First frame emits and acks immediately; second frame emits immediately
    // but waits ~50 ms (1000 / 20 fps) before acknowledging to Chrome.
    mocks.state.onFrame?.({ data: 'f1', metadata: {}, sessionId: 1 });
    await Promise.resolve();
    mocks.state.onFrame?.({ data: 'f2', metadata: {}, sessionId: 2 });
    await Promise.resolve();

    expect(received).toEqual([1, 2]);
    expect(mocks.state.acks.map((a) => a.sessionId)).toEqual([1]);

    await Bun.sleep(70);
    expect(mocks.state.acks.map((a) => a.sessionId)).toEqual([1, 2]);
    expect(mocks.state.acks[1]!.at - mocks.state.acks[0]!.at).toBeGreaterThanOrEqual(40);
  });
});
