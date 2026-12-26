/**
 * What a runner may say on the events stream, and about which thread (security
 * audit 2026-12-21, `runner-user-event-target-session-not-authorized`): a
 * sandbox runner could draw in its owner's other browser panels.
 */
import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import type { JsonObject } from '@funny/shared/json';

import { createEventsHandler } from '../../services/grpc/events-handler.js';

const context = {
  correlationId: 'c',
  method: 'events',
  principal: { runnerId: 'r1', userId: 'u1', tenantId: null },
};

/** A runner that may act on `mine` only (and, not as a sandbox, on `also-mine`). */
function stream(sandbox: boolean, desktop = false) {
  const relayed: string[] = [];
  const written: any[] = [];
  let sequence = 0;
  const handler = createEventsHandler({ isActive: () => true } as any, {
    authorizeThread: async (_context, threadId) => ['mine', 'also-mine'].includes(threadId),
    sandboxOf: async () => (sandbox ? { threadId: 'mine', desktop } : null),
    receipts: {
      accept: async (input: any, apply: () => Promise<void>) => {
        await apply();
        return { kind: 'accepted', highestContiguousSequence: input.sequence };
      },
    } as any,
    applyEvent: async (_context, event) => void relayed.push(`applied ${event.eventType}`),
    publishEvent: (_context, event) => void relayed.push(event.eventType),
    publishUserEvent: (_userId, event) => void relayed.push(event.type),
  });
  const call: any = new EventEmitter();
  call.pause = call.resume = () => {};
  call.write = (message: unknown) => written.push(message);
  handler(call, context as any);

  const send = async (frame: JsonObject) => {
    relayed.length = 0;
    call.emit('data', { session: { sessionEpoch: '1' }, ...frame });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [...relayed];
  };
  return {
    written,
    // An object without `fields` decodes as itself.
    user: (eventType: string, data: JsonObject) => send({ userEvent: { eventType, data } }),
    scoped: (eventType: string, data: JsonObject) =>
      send({
        scope: { threadId: 'mine', executionId: 'e1' },
        sequence: String(++sequence),
        event: { eventType, data },
      }),
  };
}

describe('user events', () => {
  test('a browser session of another thread is refused to any runner', async () => {
    for (const sandbox of [true, false]) {
      const { user } = stream(sandbox);
      expect(await user('browser-session:dialog', { sessionId: 'thread:other' })).toEqual([]);
      expect(await user('browser-session:dialog', { sessionId: 'thread:mine' })).toEqual([
        'browser-session:dialog',
      ]);
    }
  });

  test('a sandbox has no session, screen, device or clone but its own thread’s browser', async () => {
    const sandbox = stream(true);
    const own = stream(false);
    for (const [type, data] of [
      ['browser-session:dialog', { sessionId: 'panel-1' }],
      ['desktop-session:stream', { data: 'x' }],
      ['desktop-session:action', { threadId: 'mine' }],
      ['device-session:stream-state', { serial: 'emulator-5554' }],
      ['clone:progress', { cloneId: 'c1' }],
      ['git:refs-updated', { projectId: 'p1' }],
    ] as const) {
      expect(await sandbox.user(type, data)).toEqual([]);
      expect(await own.user(type, data)).toEqual([type]);
    }
  });
});

describe('the desktop of a sandbox', () => {
  test('is shown under its own thread', async () => {
    const { user } = stream(true, true);
    for (const type of ['desktop-session:stream', 'desktop-session:action']) {
      expect(await user(type, { threadId: 'mine' })).toEqual([type]);
    }
  });

  // Naming no thread is how the owner's own computer sends its desktop.
  test.each([
    ['no thread', {}],
    ['an empty thread', { threadId: '' }],
    ['another thread the owner has', { threadId: 'also-mine' }],
    ['a thread of someone else', { threadId: 'other' }],
    ['two threads', { threadId: 'mine', sessionId: 'thread:also-mine' }],
  ] as Array<[string, JsonObject]>)('is refused with %s', async (_label, data) => {
    expect(await stream(true, true).user('desktop-session:stream', data)).toEqual([]);
  });

  test('gives no device or clone', async () => {
    const { user } = stream(true, true);
    expect(await user('device-session:stream-state', { threadId: 'mine' })).toEqual([]);
    expect(await user('clone:progress', { threadId: 'mine' })).toEqual([]);
  });

  test('a sandbox without a desktop sends none', async () => {
    expect(await stream(true).user('desktop-session:stream', { threadId: 'mine' })).toEqual([]);
  });
});

describe('thread events', () => {
  test('relays the thread’s own events', async () => {
    const { scoped } = stream(true);
    expect(await scoped('agent:message', { content: 'hi' })).toEqual([
      'applied agent:message',
      'agent:message',
    ]);
    expect(await scoped('git:status', { statuses: [{ threadId: 'mine' }] })).toHaveLength(2);
  });

  test.each([
    ['a browser session', 'browser-session:dialog', { sessionId: 'panel-1' }],
    ['an organization event', 'org:member_added', {}],
    ['a type with no kind', 'whatever', {}],
    ['another thread in the data', 'thread:updated', { threadId: 'other' }],
    ['another thread’s git status', 'git:status', { statuses: [{ threadId: 'other' }] }],
  ] as Array<[string, string, JsonObject]>)(
    'drops %s, and the next event still passes',
    async (_label, type, data) => {
      const { scoped, written } = stream(false);
      expect(await scoped(type, data)).toEqual([]);
      expect(written.at(-1).accepted).toEqual({ highestContiguousSequence: '1' });
      expect(await scoped('agent:message', {})).toHaveLength(2);
    },
  );
});
