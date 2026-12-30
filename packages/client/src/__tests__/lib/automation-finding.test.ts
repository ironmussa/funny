import { describe, expect, test } from 'bun:test';

import { readFinding } from '@/lib/automation-finding';

describe('readFinding', () => {
  test('a JSON line reads as its id, its values and its lists', () => {
    const line = JSON.stringify({
      id: 'duplicate:a.ts + b.ts',
      copies: 1,
      commitsIn6Months: 21,
      source: [],
      largest: [{ lines: 40, places: ['a.ts:21-60', 'b.ts:28-65'] }],
    });
    expect(readFinding(line)).toEqual({
      title: 'duplicate:a.ts + b.ts',
      facts: ['copies 1', 'commits in 6 months 21'],
      lists: [{ label: 'largest', items: ['lines 40 · places a.ts:21-60, b.ts:28-65'], more: 0 }],
    });
  });

  test('a long list and a long text are cut', () => {
    const { facts, lists } = readFinding(
      JSON.stringify({
        id: 'x',
        body: 'b'.repeat(900),
        places: ['1', '2', '3', '4', '5', '6', '7'],
      }),
    );
    expect(facts[0]!.length).toBe(200);
    expect(lists).toEqual([{ label: 'places', items: ['1', '2', '3', '4', '5'], more: 2 }]);
  });

  test('a line the server cut still names what it is about; any other text stays as it is', () => {
    const title = (content: string) => readFinding(content).title;
    expect(title('{"id":"say \\"hi\\"","body":"never clos')).toBe('say "hi"');
    expect(title('unused-type:a.ts:B')).toBe('unused-type:a.ts:B');
    expect(title('{not json')).toBe('{not json');
    expect(title('{"count":1}')).toBe('{"count":1}');
  });
});
