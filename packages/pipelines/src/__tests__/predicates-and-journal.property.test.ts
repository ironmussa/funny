import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { parseSlotHolder, slotHolderOf, type SlotHolder } from '../gate.js';
import {
  executionKey,
  latestByExecution,
  type ExecutionStatus,
  type JournalEntry,
} from '../journal.js';
import { compilePredicate, evaluatePredicate } from '../yaml/predicates.js';

describe('pipelines/journal properties', () => {
  const safeIdArb = fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !s.includes('\u0000'));

  test('executionKey is injective over (nodeId, visit) pairs without null bytes', () => {
    fc.assert(
      fc.property(safeIdArb, safeIdArb, safeIdArb, safeIdArb, (n1, v1, n2, v2) => {
        const sameKey = executionKey(n1, v1) === executionKey(n2, v2);
        expect(sameKey).toBe(n1 === n2 && v1 === v2);
      }),
    );
  });

  test('latestByExecution always selects the highest attempt per (nodeId, visit)', () => {
    const entryArb: fc.Arbitrary<JournalEntry<number>> = fc.record({
      runId: fc.constant('run-1'),
      nodeId: fc.constantFrom('a', 'b', 'c'),
      visit: fc.constantFrom('1', '2', '1.1'),
      attempt: fc.integer({ min: 1, max: 20 }),
      status: fc.constantFrom<ExecutionStatus>(
        'running',
        'succeeded',
        'failed',
        'skipped',
        'cancelled',
      ),
      output: fc.integer({ min: 0, max: 100 }),
      startedAt: fc.integer({ min: 1, max: 1000 }),
    });

    fc.assert(
      fc.property(fc.array(entryArb, { maxLength: 30 }), (entries) => {
        const latest = latestByExecution(entries);
        for (const entry of entries) {
          const picked = latest.get(executionKey(entry.nodeId, entry.visit));
          expect(picked).toBeDefined();
          expect(picked!.attempt).toBeGreaterThanOrEqual(entry.attempt);
        }
      }),
    );
  });
});

describe('pipelines/gate slotHolder properties', () => {
  test('slotHolderOf round-trips through parseSlotHolder for valid holders', () => {
    const segArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,16}$/);
    const holderArb: fc.Arbitrary<SlotHolder> = fc.record({
      runId: segArb,
      nodeId: segArb,
      visit: fc.stringMatching(/^[1-9](\.[1-9]){0,2}$/),
    });

    fc.assert(
      fc.property(holderArb, (holder) => {
        expect(parseSlotHolder(slotHolderOf(holder))).toEqual(holder);
      }),
    );
  });

  test('parseSlotHolder never throws on arbitrary strings', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (raw) => {
        const parsed = parseSlotHolder(raw);
        expect(parsed === null || typeof parsed.runId === 'string').toBe(true);
      }),
    );
  });
});

describe('pipelines/yaml/predicates properties', () => {
  test('compiled and direct evaluatePredicate agree on numeric comparisons', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: -100, max: 100 }),
        fc.integer({ min: -100, max: 100 }),
        fc.constantFrom('>', '>=', '<', '<=', '='),
        async (a, b, op) => {
          const expr = `a ${op} b`;
          const scope = { a, b };
          const compiled = compilePredicate(expr);
          const direct = await evaluatePredicate(expr, scope);
          const fromCompiled = await evaluatePredicate(compiled, scope);
          expect(fromCompiled).toBe(direct);
          expect(typeof direct).toBe('boolean');
        },
      ),
      { numRuns: 40 },
    );
  });
});
