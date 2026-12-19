import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import { RelationshipGraph } from '../graph.js';
import { calculateDecayScore, cosineSimilarity, wasValidAt } from '../temporal.js';
import type { DecayClass, MemoryFact } from '../types.js';

function makeFact(overrides: Partial<MemoryFact> = {}): MemoryFact {
  return {
    id: 'f1',
    type: 'fact',
    content: 'sample',
    confidence: 1,
    source: 'test',
    tags: [],
    related: [],
    projectId: 'p1',
    createdAt: '2026-01-01T00:00:00.000Z',
    ingestedAt: '2026-01-01T00:00:00.000Z',
    validFrom: '2026-01-01T00:00:00.000Z',
    invalidAt: null,
    invalidatedBy: null,
    supersededBy: null,
    lastAccessed: '2026-01-01T00:00:00.000Z',
    accessCount: 1,
    decayClass: 'normal',
    ...overrides,
  };
}

describe('memory/temporal properties', () => {
  test('calculateDecayScore is bounded in (0, 1], monotonically non-increasing in time, and ordered slow >= normal >= fast', () => {
    const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
    const daysArb = fc.double({ min: 0, max: 365, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(
        daysArb,
        daysArb,
        fc.constantFrom<DecayClass>('slow', 'normal', 'fast'),
        (d1, d2, decayClass) => {
          const [earlier, later] = d1 <= d2 ? [d1, d2] : [d2, d1];
          const fact = makeFact({ decayClass, lastAccessed: new Date(baseMs).toISOString() });

          const s1 = calculateDecayScore(fact, new Date(baseMs + earlier * 86_400_000));
          const s2 = calculateDecayScore(fact, new Date(baseMs + later * 86_400_000));

          expect(s1).toBeGreaterThan(0);
          expect(s1).toBeLessThanOrEqual(1);
          expect(s2).toBeGreaterThan(0);
          expect(s2).toBeLessThanOrEqual(s1);

          // Ordering across decay classes at the same elapsed time.
          const atLater = new Date(baseMs + later * 86_400_000);
          const slow = calculateDecayScore(
            makeFact({ decayClass: 'slow', lastAccessed: fact.lastAccessed }),
            atLater,
          );
          const normal = calculateDecayScore(
            makeFact({ decayClass: 'normal', lastAccessed: fact.lastAccessed }),
            atLater,
          );
          const fast = calculateDecayScore(
            makeFact({ decayClass: 'fast', lastAccessed: fact.lastAccessed }),
            atLater,
          );
          expect(slow).toBeGreaterThanOrEqual(normal);
          expect(normal).toBeGreaterThanOrEqual(fast);
        },
      ),
    );
  });

  test('wasValidAt implements the exact half-open interval [validFrom, invalidAt)', () => {
    const tsArb = fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 });

    fc.assert(
      fc.property(tsArb, fc.option(tsArb, { nil: null }), tsArb, (validFrom, invalidAt, asOf) => {
        const fact = makeFact({
          validFrom: new Date(validFrom).toISOString(),
          invalidAt: invalidAt === null ? null : new Date(invalidAt).toISOString(),
        });
        const expected = asOf >= validFrom && (invalidAt === null || asOf < invalidAt);
        expect(wasValidAt(fact, new Date(asOf))).toBe(expected);
      }),
    );
  });

  test('cosineSimilarity is symmetric, bounded in [-1, 1], and 1 for identical non-zero vectors', () => {
    const coordArb = fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 16 })
          .chain((len) =>
            fc.tuple(
              fc.array(coordArb, { minLength: len, maxLength: len }),
              fc.array(coordArb, { minLength: len, maxLength: len }),
            ),
          ),
        ([aArr, bArr]) => {
          const a = new Float32Array(aArr);
          const b = new Float32Array(bArr);
          const simAB = cosineSimilarity(a, b);
          const simBA = cosineSimilarity(b, a);

          expect(simAB).toBeCloseTo(simBA, 6);
          expect(simAB).toBeGreaterThanOrEqual(-1.0001);
          expect(simAB).toBeLessThanOrEqual(1.0001);

          const hasNonZero = a.some((v) => v !== 0);
          if (hasNonZero) {
            expect(cosineSimilarity(a, a)).toBeCloseTo(1, 5);
          } else {
            expect(cosineSimilarity(a, a)).toBe(0);
          }
        },
      ),
    );
  });
});

describe('memory/RelationshipGraph properties', () => {
  type Op =
    | { kind: 'add'; a: string; b: string }
    | { kind: 'removeEdge'; a: string; b: string }
    | { kind: 'removeNode'; a: string };

  const nodeArb = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f');
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ kind: fc.constant<'add'>('add'), a: nodeArb, b: nodeArb }),
    fc.record({ kind: fc.constant<'removeEdge'>('removeEdge'), a: nodeArb, b: nodeArb }),
    fc.record({ kind: fc.constant<'removeNode'>('removeNode'), a: nodeArb }),
  );

  test('maintains symmetry, integer edgeCount (even with self-loops), and BFS traversal invariants', () => {
    fc.assert(
      fc.property(
        fc.array(opArb, { maxLength: 40 }),
        fc.array(nodeArb, { maxLength: 3 }),
        (ops, seeds) => {
          const graph = new RelationshipGraph();

          for (const op of ops) {
            if (op.kind === 'add') graph.addEdge(op.a, op.b);
            else if (op.kind === 'removeEdge') graph.removeEdge(op.a, op.b);
            else graph.removeNode(op.a);

            // edgeCount is always a non-negative integer even when self-loops exist.
            const edges = graph.edgeCount();
            expect(Number.isInteger(edges)).toBe(true);
            expect(edges).toBeGreaterThanOrEqual(0);
          }

          // Adjacency symmetry: b in related(a) <=> a in related(b).
          for (const u of ['a', 'b', 'c', 'd', 'e', 'f']) {
            for (const v of graph.getRelated(u)) {
              expect(graph.getRelated(v)).toContain(u);
            }
          }

          // BFS never includes seeds and is monotonic in maxHops.
          const hops1 = graph.traverse(seeds, 1);
          const hops2 = graph.traverse(seeds, 2);
          for (const seed of seeds) {
            expect(hops1.has(seed)).toBe(false);
            expect(hops2.has(seed)).toBe(false);
          }
          for (const node of hops1) {
            expect(hops2.has(node)).toBe(true);
          }
        },
      ),
    );
  });
});
