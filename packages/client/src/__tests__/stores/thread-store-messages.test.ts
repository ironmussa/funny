import { describe, expect, test } from 'bun:test';

import { findPersistedEchoId, type LocalMessage } from '@/stores/thread-store-messages';

function msg(id: string, role: 'user' | 'assistant', content: string): LocalMessage {
  return { id, threadId: 't1', role, content, timestamp: '2026-12-02T10:00:00.000Z' };
}

describe('findPersistedEchoId', () => {
  test('maps a just-sent optimistic message to its persisted id', () => {
    const local = [
      msg('m1', 'user', 'hi'),
      msg('m2', 'assistant', 'ok'),
      msg('optimistic-x', 'user', '3'),
    ];
    const persisted = [
      msg('m1', 'user', 'hi'),
      msg('m2', 'assistant', 'ok'),
      msg('m3', 'user', '3'),
    ];
    expect(findPersistedEchoId(local, 'optimistic-x', persisted)).toBe('m3');
  });

  test('maps a dequeued echo sent twice with the same text to the right copy', () => {
    const local = [
      msg('dequeued-a', 'user', 'go'),
      msg('a1', 'assistant', 'done'),
      msg('dequeued-b', 'user', 'go'),
    ];
    const persisted = [
      msg('p1', 'user', 'go'),
      msg('a1', 'assistant', 'done'),
      msg('p2', 'user', 'go'),
    ];
    expect(findPersistedEchoId(local, 'dequeued-a', persisted)).toBe('p1');
    expect(findPersistedEchoId(local, 'dequeued-b', persisted)).toBe('p2');
  });

  test('falls back to the rank from the end when the stored content differs', () => {
    const local = [msg('m1', 'user', 'hi'), msg('optimistic-x', 'user', 'see file')];
    const persisted = [msg('m1', 'user', 'hi'), msg('m2', 'user', 'see file <referenced-files/>')];
    expect(findPersistedEchoId(local, 'optimistic-x', persisted)).toBe('m2');
  });

  test('is undefined for a persisted id or before the message is stored', () => {
    const local = [msg('m1', 'user', 'hi'), msg('optimistic-x', 'user', '3')];
    expect(findPersistedEchoId(local, 'm1', [msg('m1', 'user', 'hi')])).toBeUndefined();
    expect(findPersistedEchoId(local, 'optimistic-x', [])).toBeUndefined();
    // Never the previous prompt when the new one is not stored yet.
    expect(findPersistedEchoId(local, 'optimistic-x', [msg('m1', 'user', 'hi')])).toBeUndefined();
    const repeated = [msg('m1', 'user', '3'), msg('optimistic-y', 'user', '3')];
    expect(findPersistedEchoId(repeated, 'optimistic-y', [msg('m1', 'user', '3')])).toBeUndefined();
  });
});
