/**
 * Waits for a person, from gate outcome records (openspec
 * factory-outcomes-over-time, D4), and their figures in the breakdown.
 */
import { describe, expect, test } from 'bun:test';

import { EMPTY_FACTORY_RUN_METRICS } from '@funny/shared/contracts/factory';
import type { FactoryGateOutcomeRecord } from '@funny/shared/contracts/factory-gate-outcomes';

import { summarizeOutcomes, type OutcomeRun } from '../../../services/factory/outcomes/index.js';
import { personWaitsOf } from '../../../services/factory/outcomes/person-waits.js';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function record(over: Partial<FactoryGateOutcomeRecord>): FactoryGateOutcomeRecord {
  return {
    id: crypto.randomUUID(),
    runId: 'r',
    factoryId: 'f',
    gate: 'risk',
    headSha: 'A',
    outcome: 'pass',
    reason: null,
    mode: 'enforce',
    state: 'resolved',
    threadId: null,
    costUsd: null,
    startedAt: null,
    decidedAt: new Date(NOW - 10 * HOUR).toISOString(),
    resolvedBy: null,
    resolvedAt: null,
    carriedSha: null,
    ...over,
  };
}

describe('personWaitsOf', () => {
  test('a member approved a held merge: one wait, with how long it lasted', () => {
    const waits = personWaitsOf({ state: 'merged' }, [
      record({
        outcome: 'hold',
        resolvedBy: 'person',
        resolvedAt: new Date(NOW - 8 * HOUR).toISOString(),
      }),
    ]);
    expect(waits).toEqual({ recorded: true, waits: 1, waitMs: [2 * HOUR] });
  });

  test('the agent got past a failed review: no wait', () => {
    const waits = personWaitsOf({ state: 'merged' }, [
      record({ gate: 'review', outcome: 'fail', resolvedBy: 'agent', resolvedAt: 'x' }),
      record({ gate: 'review', outcome: 'pass' }),
    ]);
    expect(waits).toEqual({ recorded: true, waits: 0, waitMs: [] });
  });

  test('a run stopped while held: one wait', () => {
    const waits = personWaitsOf({ state: 'stopped' }, [record({ outcome: 'hold', state: 'open' })]);
    expect(waits.waits).toBe(1);
  });

  test('a hold still open on a run in flight is not a wait yet', () => {
    expect(
      personWaitsOf({ state: 'waiting_ci' }, [record({ outcome: 'fail', state: 'open' })]).waits,
    ).toBe(0);
  });

  test('a run with no record is not recorded', () => {
    expect(personWaitsOf({ state: 'merged' }, [])).toEqual({
      recorded: false,
      waits: 0,
      waitMs: [],
    });
  });
});

function makeRun(id: string, state: OutcomeRun['state']): OutcomeRun {
  return {
    id,
    state,
    startedAt: new Date(NOW - 24 * HOUR).toISOString(),
    admittedAt: null,
    completedAt: new Date(NOW - HOUR).toISOString(),
    flowSource: 'repository',
    flowCommit: 'c1',
    flowBuildVersion: null,
    metrics: { ...EMPTY_FACTORY_RUN_METRICS },
    reviews: [],
    triage: null,
    stepOptions: [
      {
        stepId: 'implement',
        threadId: `t-${id}`,
        provider: 'claude',
        model: 'sonnet',
        effort: null,
        permissionMode: 'autoEdit',
        allowedTools: null,
        disallowedTools: null,
        thread: 'continue',
      },
    ],
    roleThreads: [],
  };
}

describe('summarizeOutcomes person waits', () => {
  test('mean waits, median wait time and merges nobody acted on', () => {
    const runs = [makeRun('a', 'merged'), makeRun('b', 'merged'), makeRun('c', 'stopped')];
    const gateRecords = new Map([
      [
        'a',
        [
          record({
            outcome: 'hold',
            resolvedBy: 'person',
            resolvedAt: new Date(NOW - 6 * HOUR).toISOString(),
          }),
        ],
      ],
      ['b', [record({ gate: 'ci', outcome: 'pass' })]],
      ['c', [record({ outcome: 'hold', state: 'open' })]],
    ]);
    const [group] = summarizeOutcomes(runs, new Map(), 30, NOW, undefined, { gateRecords }).groups;
    expect(group).toMatchObject({
      meanPersonWaits: 2 / 3,
      medianPersonWaitMs: 4 * HOUR,
      mergedWithoutPerson: 1,
      personWaitRuns: 3,
    });
  });

  test('a group without any record shows the figures as not recorded', () => {
    const [group] = summarizeOutcomes([makeRun('a', 'merged')], new Map(), 30, NOW).groups;
    expect(group).toMatchObject({
      meanPersonWaits: null,
      medianPersonWaitMs: null,
      mergedWithoutPerson: null,
      personWaitRuns: 0,
    });
  });
});
