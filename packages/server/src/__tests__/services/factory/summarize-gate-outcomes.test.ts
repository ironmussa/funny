/**
 * The per-gate audit summary (openspec factory-gate-outcomes, D7).
 */
import { describe, expect, test } from 'bun:test';

import type { FactoryGateOutcomeRecord } from '@funny/shared/contracts/factory-gate-outcomes';

import { summarizeGateOutcomes } from '../../../services/factory/outcomes/summarize-gate-outcomes.js';

let n = 0;
function record(over: Partial<FactoryGateOutcomeRecord>): FactoryGateOutcomeRecord {
  n += 1;
  return {
    id: `g${n}`,
    runId: `r${n}`,
    factoryId: 'f1',
    gate: 'risk',
    headSha: 'A',
    outcome: 'hold',
    reason: null,
    mode: 'enforce',
    state: 'resolved',
    threadId: null,
    costUsd: null,
    startedAt: null,
    decidedAt: '2026-12-14T10:00:00.000Z',
    resolvedBy: 'person',
    resolvedAt: '2026-12-14T10:30:00.000Z',
    carriedSha: 'A',
    ...over,
  };
}

describe('summarizeGateOutcomes', () => {
  // The spec's scenario: approvals that changed nothing are counted.
  test('ten risk holds: eight approved on the held commit, two after a change', () => {
    const rows = [
      ...Array.from({ length: 8 }, () => record({})),
      ...Array.from({ length: 2 }, () => record({ carriedSha: 'B' })),
    ];
    expect(summarizeGateOutcomes(rows)).toEqual([
      {
        gate: 'risk',
        decisions: 10,
        held: 10,
        byAgent: 0,
        byPersonUnchanged: 8,
        byPersonChanged: 2,
        automatic: 0,
        open: 0,
        medianHeldMs: 30 * 60 * 1000,
        costUsd: 0,
      },
    ]);
  });

  test('passes count as decisions, not holds; open ones and costs add up', () => {
    const rows = [
      record({ gate: 'review', outcome: 'pass', resolvedBy: null, costUsd: 0.5 }),
      record({
        gate: 'review',
        outcome: 'fail',
        resolvedBy: 'agent',
        carriedSha: 'B',
        costUsd: 0.25,
      }),
      record({
        gate: 'review',
        outcome: 'fail',
        state: 'open',
        resolvedBy: null,
        resolvedAt: null,
      }),
    ];
    expect(summarizeGateOutcomes(rows)).toEqual([
      expect.objectContaining({
        gate: 'review',
        decisions: 3,
        held: 2,
        byAgent: 1,
        open: 1,
        costUsd: 0.75,
      }),
    ]);
  });

  test('a gate that never decided is left out', () => {
    expect(summarizeGateOutcomes([])).toEqual([]);
  });
});
