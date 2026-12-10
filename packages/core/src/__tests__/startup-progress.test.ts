import { describe, expect, test } from 'bun:test';

import { createStartupTracker } from '../agents/startup-progress.js';

const hook = (subtype: string, id: string, event = 'SessionStart') => ({
  type: 'system',
  subtype,
  hook_id: id,
  hook_event: event,
});

describe('createStartupTracker', () => {
  test('counts the start hooks of each event as they begin and end', () => {
    const tracker = createStartupTracker();
    expect(tracker.next(hook('hook_started', 'a'))).toMatchObject({
      phase: 'hooks',
      hookEvent: 'SessionStart',
      hooksDone: 0,
      hooksTotal: 1,
    });
    tracker.next(hook('hook_started', 'b'));
    expect(tracker.next(hook('hook_response', 'a'))).toMatchObject({ hooksDone: 1, hooksTotal: 2 });
    expect(tracker.next(hook('hook_started', 'c', 'UserPromptSubmit'))).toMatchObject({
      hookEvent: 'UserPromptSubmit',
      hooksDone: 0,
      hooksTotal: 1,
    });
  });

  test('says how long the oldest hook still running has run', () => {
    let now = 1_000;
    const tracker = createStartupTracker(undefined, () => now);
    tracker.next(hook('hook_started', 'a'));
    now = 2_000;
    tracker.next(hook('hook_started', 'b'));
    now = 9_000;
    expect(tracker.next(hook('hook_response', 'b'))).toMatchObject({ hookWaitMs: 8_000 });
    now = 30_000;
    const last = tracker.next(hook('hook_response', 'a'));
    expect(last).toMatchObject({ hooksDone: 2, hooksTotal: 2 });
    expect(last).not.toHaveProperty('hookWaitMs');
  });

  test('reports the launch on creation and every step to the emitter', () => {
    const emitted: unknown[] = [];
    const tracker = createStartupTracker(
      (msg) => emitted.push(msg),
      () => 0,
    );
    tracker.next(hook('hook_started', 'a'));
    tracker.next({ type: 'system', subtype: 'status' });
    expect(emitted).toEqual([
      { type: 'startup', phase: 'launching' },
      {
        type: 'startup',
        phase: 'hooks',
        hookEvent: 'SessionStart',
        hooksDone: 0,
        hooksTotal: 1,
        hookWaitMs: 0,
      },
    ]);
  });

  test('reports the request to the model once the session is initialized', () => {
    const tracker = createStartupTracker();
    expect(tracker.next({ type: 'system', subtype: 'init' })).toEqual({
      type: 'startup',
      phase: 'requesting',
    });
  });

  test('goes quiet after the first answer, so tool-call hooks are not a start', () => {
    const tracker = createStartupTracker();
    expect(tracker.next({ type: 'assistant' })).toBeNull();
    expect(tracker.next(hook('hook_started', 'p', 'PreToolUse'))).toBeNull();
    expect(tracker.next({ type: 'system', subtype: 'init' })).toBeNull();
  });

  test('ignores system messages that are not part of the start', () => {
    const tracker = createStartupTracker();
    expect(tracker.next({ type: 'system', subtype: 'status' })).toBeNull();
    expect(tracker.next({ type: 'system', subtype: 'hook_started' })).toBeNull();
  });
});
