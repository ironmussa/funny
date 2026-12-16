import { describe, expect, test } from 'bun:test';

import { createUserInputGuard } from '../embedded-browser/user-input-guard.js';
import type { CdpPayload, DebuggerLike } from '../relay/types.js';

function fakeDebugger() {
  const pending: Array<() => void> = [];
  const dbg: DebuggerLike = {
    isAttached: () => true,
    attach: () => {},
    on: () => {},
    sendCommand: () =>
      new Promise<CdpPayload>((resolve) => {
        pending.push(() => resolve({}));
      }),
  };
  return { dbg, finishAll: () => pending.splice(0).forEach((done) => done()) };
}

describe('createUserInputGuard', () => {
  test("ignores clicks and scrolls while the agent's CDP input runs and just after", async () => {
    let t = 0;
    const guard = createUserInputGuard({ now: () => t, settleMs: 400, throttleMs: 0 });
    const { dbg, finishAll } = fakeDebugger();
    const cdp = guard.wrap(dbg);

    const click = cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed' });
    expect(guard.isUserInput('pointer')).toBe(false);
    finishAll();
    await click;
    t = 300;
    expect(guard.isUserInput('pointer')).toBe(false);
    t = 400;
    expect(guard.isUserInput('pointer')).toBe(true);
  });

  test('a key is always the user, since CDP keys fire no before-input-event', () => {
    const guard = createUserInputGuard({ now: () => 0, throttleMs: 0 });
    const { dbg } = fakeDebugger();
    void guard.wrap(dbg).sendCommand('Input.dispatchKeyEvent', { type: 'keyDown' });
    expect(guard.isUserInput('key')).toBe(true);
  });

  test('other CDP commands do not mark the agent as acting', () => {
    const guard = createUserInputGuard({ now: () => 0, throttleMs: 0 });
    const { dbg } = fakeDebugger();
    void guard.wrap(dbg).sendCommand('Page.navigate', { url: 'https://a.test' });
    expect(guard.isUserInput('pointer')).toBe(true);
  });

  test('reports at most once per throttle window', () => {
    let t = 0;
    const guard = createUserInputGuard({ now: () => t, throttleMs: 1_000 });
    expect(guard.isUserInput('pointer')).toBe(true);
    t = 500;
    expect(guard.isUserInput('key')).toBe(false);
    t = 1_000;
    expect(guard.isUserInput('key')).toBe(true);
  });
});
