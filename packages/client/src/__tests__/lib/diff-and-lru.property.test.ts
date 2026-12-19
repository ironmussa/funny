import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { compareThreadsForList } from '../../data/threads/order.js';
import { CharBudgetLru } from '../../lib/char-budget-lru.js';
import { computeWordDiff, type CharRange } from '../../lib/diff/word-diff.js';

function stripRanges(text: string, ranges: readonly CharRange[]): string {
  let out = '';
  let cursor = 0;
  for (const [start, end] of ranges) {
    out += text.slice(cursor, start);
    cursor = end;
  }
  return out + text.slice(cursor);
}

describe('diff/word-diff properties', () => {
  test('ranges are strictly ordered, non-overlapping, in-bounds, and reconstruct the same common subsequence', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 80 }),
        fc.string({ maxLength: 80 }),
        (oldText, newText) => {
          const { del, add } = computeWordDiff(oldText, newText);

          for (const [ranges, len] of [
            [del, oldText.length],
            [add, newText.length],
          ] as const) {
            let prevEnd = 0;
            for (const [start, end] of ranges) {
              expect(start).toBeGreaterThanOrEqual(prevEnd);
              expect(end).toBeGreaterThan(start);
              expect(end).toBeLessThanOrEqual(len);
              prevEnd = end;
            }
          }

          if (del.length > 0 || add.length > 0) {
            expect(stripRanges(oldText, del)).toBe(stripRanges(newText, add));
          }
        },
      ),
    );
  });

  test('identical strings always produce empty word diffs', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (text) => {
        expect(computeWordDiff(text, text)).toEqual({ del: [], add: [] });
      }),
    );
  });
});

describe('CharBudgetLru properties', () => {
  type Op =
    | { kind: 'set'; key: string; chars: number; owner?: string }
    | { kind: 'get'; key: string }
    | { kind: 'delete'; key: string }
    | { kind: 'clear' };

  const keyArb = fc.constantFrom('k1', 'k2', 'k3', 'k4', 'k5');
  const ownerArb = fc.option(fc.constantFrom('o1', 'o2', 'o3'), { nil: undefined });
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      kind: fc.constant<'set'>('set'),
      key: keyArb,
      chars: fc.integer({ min: 0, max: 30 }),
      owner: ownerArb,
    }),
    fc.record({ kind: fc.constant<'get'>('get'), key: keyArb }),
    fc.record({ kind: fc.constant<'delete'>('delete'), key: keyArb }),
    fc.constant<Op>({ kind: 'clear' }),
  );

  test('never exceeds maxEntries or maxChars and never goes negative on chars', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 5, max: 25 }),
        fc.array(opArb, { maxLength: 50 }),
        (maxEntries, maxChars, ops) => {
          const lru = new CharBudgetLru<number>(maxEntries, maxChars);
          let seq = 0;

          for (const op of ops) {
            if (op.kind === 'set') lru.set(op.key, ++seq, op.chars, op.owner);
            else if (op.kind === 'get') lru.get(op.key);
            else if (op.kind === 'delete') lru.delete(op.key);
            else lru.clear();

            expect(lru.size).toBeGreaterThanOrEqual(0);
            expect(lru.size).toBeLessThanOrEqual(maxEntries);
            expect(lru.chars).toBeGreaterThanOrEqual(0);
            expect(lru.chars).toBeLessThanOrEqual(maxChars);
          }
        },
      ),
    );
  });
});

describe('threads/order compareThreadsForList properties', () => {
  const isoArb = fc.option(
    fc
      .integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 })
      .map((ms) => new Date(ms).toISOString()),
    { nil: undefined },
  );
  const threadArb = fc.record({
    pinned: fc.boolean(),
    completedAt: isoArb,
    createdAt: fc
      .integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 })
      .map((ms) => new Date(ms).toISOString()),
  });

  test('is a strict weak ordering (reflexive, antisymmetric, transitive) with pinned threads first', () => {
    fc.assert(
      fc.property(threadArb, threadArb, threadArb, (a, b, c) => {
        expect(compareThreadsForList(a, a)).toBe(0);
        // `+ 0` turns -0 into 0: `toBe` tells them apart, and equal threads compare as either.
        expect(Math.sign(compareThreadsForList(a, b)) + 0).toBe(
          -Math.sign(compareThreadsForList(b, a)) + 0,
        );

        if (compareThreadsForList(a, b) <= 0 && compareThreadsForList(b, c) <= 0) {
          expect(compareThreadsForList(a, c)).toBeLessThanOrEqual(0);
        }
        if (a.pinned && !b.pinned) {
          expect(compareThreadsForList(a, b)).toBeLessThan(0);
        }
      }),
    );
  });
});
