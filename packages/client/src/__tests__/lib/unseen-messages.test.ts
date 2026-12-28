import { describe, expect, test } from 'bun:test';

import { AUTO_RESUME_MESSAGE_AUTHOR } from '@funny/shared';

import { seenMarkOf, unseenItemIds, type SeenMark, type SeenMessage } from '@/lib/unseen-messages';

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

const message = (
  id: string,
  second: number,
  overrides: Partial<SeenMessage> = {},
): SeenMessage => ({
  id,
  role: 'assistant',
  content: `text of ${id}`,
  timestamp: at(second),
  ...overrides,
});
const prompt = (id: string, second: number, author?: string) =>
  message(id, second, { role: 'user', author });

function markOf(messages: SeenMessage[]): SeenMark {
  const mark = seenMarkOf(messages);
  if (!mark) throw new Error('no mark');
  return mark;
}

const SEEN = [prompt('u1', 1), message('a1', 2, { toolCalls: [{ id: 'c1' }] })];
const mark = markOf(SEEN);
const all = { hasOlder: false };

describe('unseenItemIds', () => {
  test('nothing new', () => {
    expect(unseenItemIds(SEEN, mark, all)).toEqual([]);
  });

  test('texts and tool calls written since, in order', () => {
    const now = [
      ...SEEN,
      message('a2', 3, { toolCalls: [{ id: 'c2' }] }),
      message('a3', 4, { content: ' ', toolCalls: [{ id: 'c3' }] }),
    ];
    expect(unseenItemIds(now, mark, all)).toEqual(['a2', 'c2', 'c3']);
  });

  test('a message that grew is new as a whole', () => {
    const grown = [SEEN[0], message('a1', 2, { content: 'text of a1, and the rest of it' })];
    expect(unseenItemIds(grown, mark, all)).toEqual(['a1']);
  });

  test('a call added to the last message seen is new, its text is not', () => {
    const more = [SEEN[0], message('a1', 2, { toolCalls: [{ id: 'c1' }, { id: 'c2' }] })];
    expect(unseenItemIds(more, mark, all)).toEqual(['c2']);
  });

  test("the user's own prompt is not new, what answers it is", () => {
    expect(unseenItemIds([...SEEN, prompt('u2', 3)], mark, all)).toEqual([]);
    expect(unseenItemIds([...SEEN, prompt('u2', 3), message('a2', 4)], mark, all)).toEqual(['a2']);
    expect(
      unseenItemIds([...SEEN, prompt('u2', 3, AUTO_RESUME_MESSAGE_AUTHOR)], mark, all),
    ).toEqual([]);
  });

  test('a prompt from another thread or the factory is new', () => {
    expect(unseenItemIds([...SEEN, prompt('u2', 3, 'thread:t2')], mark, all)).toEqual(['u2']);
    expect(unseenItemIds([...SEEN, prompt('u2', 3, 'factory')], mark, all)).toEqual(['u2']);
  });

  test('a message not stored yet is no mark: it comes back under another id', () => {
    const sent = [...SEEN, prompt('optimistic-1', 3)];
    expect(markOf(sent).messageId).toBe('a1');
  });

  test('a mark whose message is gone falls back to its time', () => {
    const rewound = [SEEN[0], message('a9', 5)];
    expect(unseenItemIds(rewound, mark, all)).toEqual(['a9']);
  });

  test('a mark before the loaded messages leaves the start unknown', () => {
    expect(unseenItemIds([message('a8', 8)], mark, { hasOlder: true })).toBeNull();
    expect(unseenItemIds([message('a8', 8)], mark, { hasOlder: false })).toEqual(['a8']);
  });

  test('with `until`, what arrives or grows while the user watches is not new', () => {
    const now = [
      SEEN[0],
      message('a1', 2, { content: 'text of a1, still growing' }),
      message('recovered', 3),
      message('live', 30),
    ];
    expect(unseenItemIds(now, mark, { hasOlder: false, until: at(10) })).toEqual(['recovered']);
  });
});
