import { describe, expect, test } from 'bun:test';

import { idsAfterMove, queuedPreview } from '@/lib/queued-preview';

describe('queuedPreview', () => {
  test.each([
    ['**Bold** and `code`', 'Bold and code'],
    ['the **`gix`** build', 'the gix build'],
    ['## Title\n\n- [x] done\n1. first\n> quoted', 'Title\n\ndone\nfirst\nquoted'],
    ['see [the plan](https://x.dev/a) and *this*', 'see the plan and this'],
    ['```ts\nconst a = `x`;\n```\nafter', 'const a = `x`;\nafter'],
  ])('%j', (content, shown) => {
    expect(queuedPreview(content)).toBe(shown);
  });

  test('leaves names, globs and code as they are', () => {
    for (const text of ['set MY_ENV_VAR and other_name', 'src/*.ts and lib/*.ts', '2 * 3 * 4']) {
      expect(queuedPreview(text)).toBe(text);
    }
    expect(queuedPreview('run `a_b_c **x**`')).toBe('run a_b_c **x**');
  });

  test('a message with nothing but marks is shown as written', () => {
    expect(queuedPreview('---')).toBe('---');
  });
});

describe('idsAfterMove', () => {
  const ids = ['a', 'b', 'c'];
  test('puts the message above or below the target', () => {
    expect(idsAfterMove(ids, { movedId: 'c', targetId: 'a', edge: 'top' })).toEqual([
      'c',
      'a',
      'b',
    ]);
    expect(idsAfterMove(ids, { movedId: 'a', targetId: 'b', edge: 'bottom' })).toEqual([
      'b',
      'a',
      'c',
    ]);
  });
  test('answers the same list when nothing moves', () => {
    expect(idsAfterMove(ids, { movedId: 'a', targetId: 'b', edge: 'top' })).toBe(ids);
    expect(idsAfterMove(ids, { movedId: 'gone', targetId: 'b', edge: 'top' })).toBe(ids);
  });
});
