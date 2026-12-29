import { describe, expect, test } from 'bun:test';

import {
  appendLiveMessages,
  appendNewerMessages,
  dropLastUserMessage,
  findPersistedEchoId,
  MAX_LOADED_MESSAGES,
  prependOlderMessages,
  trimWindowHead,
  trimWindowTail,
  type LocalMessage,
} from '@/stores/thread-store-messages';
import type { ThreadWithMessages } from '@/stores/thread-types';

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

describe('message window cap', () => {
  const window = (from: number, count: number, userEvery = 0): LocalMessage[] =>
    Array.from({ length: count }, (_, i) =>
      msg(`m${from + i}`, userEvery && (from + i) % userEvery === 0 ? 'user' : 'assistant', ''),
    );

  test('trimWindowHead drops the oldest end past the cap and makes it loadable', () => {
    const messages = window(0, 610, 100);
    const trimmed = trimWindowHead({ hasMore: false, windowStart: 5 }, messages, 600);
    expect(trimmed.messages).toHaveLength(600);
    expect(trimmed.messages[0].id).toBe('m10');
    expect(trimmed.hasMore).toBe(true);
    expect(trimmed.windowStart).toBe(15);
    // m0 is the last user message dropped: the window starts mid-turn after it.
    expect(trimmed.leadingUserMessage?.id).toBe('m0');
  });

  test('trimWindowHead leaves a window that fits untouched', () => {
    const messages = window(0, 3);
    const trimmed = trimWindowHead({ hasMore: false, windowStart: 0 }, messages, 600);
    expect(trimmed.messages).toBe(messages);
    expect(trimmed.hasMore).toBe(false);
    expect(trimmed.windowStart).toBe(0);
  });

  test('trimWindowTail drops the newest end past the cap and makes it loadable', () => {
    const messages = window(0, 605);
    const trimmed = trimWindowTail({ hasMoreAfter: false }, messages, 600);
    expect(trimmed.messages).toHaveLength(600);
    expect(trimmed.messages.at(-1)?.id).toBe('m599');
    expect(trimmed.hasMoreAfter).toBe(true);
  });

  test('appendLiveMessages keeps the window at the cap, tool calls leaving with their message', () => {
    const messages = window(0, MAX_LOADED_MESSAGES);
    messages[0] = { ...messages[0], toolCalls: [{ id: 'tc0' }] };
    const thread = { id: 't1', messages, hasMore: false, windowStart: 0 } as any;
    const next = appendLiveMessages(thread, [msg('live', 'assistant', 'x')]);
    expect(next.messages).toHaveLength(MAX_LOADED_MESSAGES);
    expect(next.messages.at(-1)?.id).toBe('live');
    expect(next.messages.some((m) => m.toolCalls?.some((tc: any) => tc.id === 'tc0'))).toBe(false);
    expect(next.hasMore).toBe(true);
    expect(next.windowStart).toBe(1);
  });
});

describe('the prompts kept beside the loaded messages', () => {
  const loaded = (
    messages: LocalMessage[],
    more: Partial<ThreadWithMessages> = {},
  ): ThreadWithMessages =>
    // SAFETY: the functions under test read only the message window's fields.
    ({ id: 't1', messages, ...more }) as ThreadWithMessages;

  test("an older page keeps its turn's prompt apart only while it is not loaded", () => {
    const reply = msg('a2', 'assistant', 'done');
    const prompt = msg('u1', 'user', 'go');
    const page = [msg('a1', 'assistant', 'on it')];
    expect(prependOlderMessages(loaded([reply]), page, prompt).leadingUserMessage).toBe(prompt);
    expect(
      prependOlderMessages(loaded([reply]), [prompt, ...page], prompt).leadingUserMessage,
    ).toBeUndefined();
    expect(
      prependOlderMessages(loaded([reply]), page, undefined).leadingUserMessage,
    ).toBeUndefined();
  });

  test('the last prompt takes the stored id with its bubble, and only its own', () => {
    const first = msg('optimistic-a', 'user', 'one');
    const last = msg('optimistic-b', 'user', 'two');
    const thread = loaded([first, last], { lastUserMessage: last });
    expect(appendNewerMessages(thread, [msg('s1', 'user', 'one')]).lastUserMessage).toBe(last);
    expect(appendNewerMessages(thread, [msg('s2', 'user', 'two')]).lastUserMessage?.id).toBe('s2');
  });

  test('a message that was not sent leaves, and the prompt before it is the last again', () => {
    const before = msg('u1', 'user', 'one');
    const reply = msg('a1', 'assistant', 'done');
    const unsent = msg('optimistic-b', 'user', 'two');
    const undone = dropLastUserMessage(
      loaded([before, reply, unsent], { lastUserMessage: unsent }),
    );
    expect(undone.messages).toEqual([before, reply]);
    expect(undone.lastUserMessage).toBe(before);
    const noPrompt = loaded([reply]);
    expect(dropLastUserMessage(noPrompt)).toBe(noPrompt);
  });
});
