import { describe, expect, test } from 'bun:test';

import { isRunnerUserEventType } from '../runner-protocol.js';

describe('isRunnerUserEventType', () => {
  test('allows browser-session events and clone progress', () => {
    expect(isRunnerUserEventType('browser-session:frame')).toBe(true);
    expect(isRunnerUserEventType('clone:progress')).toBe(true);
    expect(isRunnerUserEventType('activity:progress')).toBe(true);
  });

  test('allows the live device video and its state', () => {
    expect(isRunnerUserEventType('device-session:stream')).toBe(true);
    expect(isRunnerUserEventType('device-session:stream-state')).toBe(true);
    expect(isRunnerUserEventType('device-session:leases')).toBe(true);
    expect(isRunnerUserEventType('device-session:input')).toBe(false);
  });

  // Regression: refused here, every refresh about a whole repository (a commit
  // from a terminal, a finished fetch) was dropped on its way to the browser.
  test('allows the change notice of a project repository', () => {
    expect(isRunnerUserEventType('git:refs-updated')).toBe(true);
    expect(isRunnerUserEventType('git:status')).toBe(false);
  });

  test('refuses thread events, which must be scoped to a thread', () => {
    expect(isRunnerUserEventType('agent:message')).toBe(false);
    expect(isRunnerUserEventType('thread:updated')).toBe(false);
    expect(isRunnerUserEventType('clone:progressX')).toBe(false);
    // Activity rows travel over the data channel, never as runner user events.
    expect(isRunnerUserEventType('activity:updated')).toBe(false);
  });
});
