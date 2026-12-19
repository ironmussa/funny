import { describe, expect, test } from 'bun:test';

import type { FactoryWaitReason } from '@funny/shared/contracts/factory';
import * as fc from 'fast-check';

import {
  inCycle,
  sameWaitReason,
  waitReasonFor,
} from '../../../services/factory/admission/factory-dependencies.js';
import {
  checkTestWeakening,
  isTestFile,
} from '../../../services/factory/test-guard/factory-test-weakening.js';

describe('factory-dependencies properties', () => {
  test('inCycle detects injected cycles without false positives on DAGs and always terminates', () => {
    const dagArb = fc
      .integer({ min: 2, max: 10 })
      .chain((n) =>
        fc.tuple(
          fc.constant(n),
          fc.tuple(
            ...Array.from({ length: n }, (_, i) =>
              i === 0
                ? fc.constant<number[]>([])
                : fc.uniqueArray(fc.integer({ min: 0, max: i - 1 }), { maxLength: i }),
            ),
          ),
        ),
      );

    fc.assert(
      fc.property(dagArb, ([n, edges]) => {
        const graph = new Map<number, number[]>();
        for (let i = 0; i < n; i++) graph.set(i, edges[i]!);

        // No node in a DAG is in a cycle.
        for (let i = 0; i < n; i++) {
          expect(inCycle(i, graph)).toBe(false);
        }

        // Inject a cycle: 0 -> 1 -> ... -> n-1 -> 0.
        const cyclic = new Map<number, number[]>();
        for (let i = 0; i < n; i++) {
          cyclic.set(i, [...(edges[i] ?? []), (i + 1) % n]);
        }
        for (let i = 0; i < n; i++) {
          expect(inCycle(i, cyclic)).toBe(true);
        }
      }),
    );
  });

  test('sameWaitReason is reflexive and symmetric, and waitReasonFor returns null when all blockers are closed', () => {
    const reasonArb: fc.Arbitrary<FactoryWaitReason | null> = fc.option(
      fc.record({
        kind: fc.constantFrom<FactoryWaitReason['kind']>(
          'circular',
          'blocker-not-sent',
          'blocker-failed',
          'blocker-in-progress',
          'blockers-unreadable',
        ),
        blockers: fc.array(fc.integer({ min: 1, max: 500 }), { maxLength: 5 }),
      }),
      { nil: null },
    );

    fc.assert(
      fc.property(reasonArb, reasonArb, (a, b) => {
        expect(sameWaitReason(a, a)).toBe(true);
        expect(sameWaitReason(a, b)).toBe(sameWaitReason(b, a));
      }),
    );

    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 1000 }), { maxLength: 8 }), (blockerNums) => {
        const reason = waitReasonFor({
          repo: 'owner/repo',
          issue: 9999,
          blockers: blockerNums.map((number) => ({ repo: 'owner/repo', number, open: false })),
          latestRuns: new Map(),
          queueGraph: new Map(),
        });
        expect(reason).toBeNull();
      }),
    );
  });
});

describe('factory-test-weakening properties', () => {
  test('never throws on arbitrary diffs and bounds findings to <= 50', () => {
    const fileArb = fc.record({
      path: fc.oneof(
        fc.stringMatching(/^src\/[a-z0-9/_-]{1,20}\.test\.ts$/),
        fc.stringMatching(/^src\/[a-z0-9/_-]{1,20}\.ts$/),
      ),
      status: fc.constantFrom<'added' | 'modified' | 'removed' | 'renamed'>(
        'added',
        'modified',
        'removed',
        'renamed',
      ),
      additions: fc.integer({ min: 0, max: 100 }),
      deletions: fc.integer({ min: 0, max: 100 }),
      patch: fc.option(fc.string({ maxLength: 120 }), { nil: undefined }),
    });

    fc.assert(
      fc.property(fc.array(fileArb, { maxLength: 15 }), fc.boolean(), (files, truncated) => {
        const findings = checkTestWeakening({ files, truncated });
        expect(findings.length).toBeLessThanOrEqual(50);

        if (truncated) {
          expect(findings.some((f) => f.kind === 'file-list-truncated')).toBe(true);
        }
        const hasRemovedTest = files.some((f) => f.status === 'removed' && isTestFile(f.path));
        if (hasRemovedTest && findings.length < 50) {
          expect(findings.some((f) => f.kind === 'test-file-removed')).toBe(true);
        }
      }),
    );
  });

  test('adding .skip or .only on any test file is always detected', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^packages\/[a-z]{1,8}\/src\/[a-z]{1,8}\.test\.ts$/),
        fc.constantFrom('test.skip("x", () => {})', 'it.only("y", () => {})'),
        (path, addedLine) => {
          const findings = checkTestWeakening({
            files: [
              {
                path,
                status: 'modified',
                additions: 1,
                deletions: 0,
                patch: `@@ -1,1 +1,2 @@\n+${addedLine}`,
              },
            ],
            truncated: false,
          });
          expect(findings.length).toBeGreaterThan(0);
        },
      ),
    );
  });
});
