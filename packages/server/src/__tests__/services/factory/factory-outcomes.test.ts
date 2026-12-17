/**
 * Outcome breakdown (openspec factory-definition-and-measurement, tasks 1.3 & 1.4):
 * grouping by step, provider, model and flow version, attributing run-level
 * figures to the implementing step, handling unrecorded role agents, and
 * reading from storage over a rolling window.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { EMPTY_FACTORY_RUN_METRICS, type FactoryStepTiming } from '@funny/shared/contracts/factory';

import {
  readFactoryOutcomes,
  summarizeOutcomes,
  type OutcomeRun,
} from '../../../services/factory/outcomes/index.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function makeRun(overrides: Partial<OutcomeRun> & { id: string }): OutcomeRun {
  return {
    state: 'merged',
    startedAt: new Date(NOW - 2 * DAY).toISOString(),
    admittedAt: new Date(NOW - 2 * DAY).toISOString(),
    completedAt: new Date(NOW - 2 * DAY + 30 * 60 * 1000).toISOString(),
    flowSource: 'repository',
    flowCommit: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
    flowBuildVersion: null,
    metrics: { ...EMPTY_FACTORY_RUN_METRICS },
    reviews: [],
    triage: null,
    stepOptions: [
      {
        stepId: 'implement',
        threadId: `t-${overrides.id}`,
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
    ...overrides,
  };
}

function timing(
  step: string,
  startedAt: string,
  durationMs: number,
  visit = '1',
): FactoryStepTiming {
  return {
    step,
    visit,
    attempt: 1,
    status: 'succeeded',
    startedAt,
    finishedAt: new Date(Date.parse(startedAt) + durationMs).toISOString(),
  };
}

describe('summarizeOutcomes', () => {
  test('returns empty groups for an empty window', () => {
    const oldRun = makeRun({
      id: 'old',
      startedAt: new Date(NOW - 40 * DAY).toISOString(),
    });
    const result = summarizeOutcomes([oldRun], new Map(), 30, NOW);
    expect(result).toEqual({ windowDays: 30, totalRuns: 0, groups: [] });
  });

  test('groups implementing runs separately by model and attributes run-level figures', () => {
    const baseStart = new Date(NOW - 3 * DAY).toISOString();
    const runs: OutcomeRun[] = [
      makeRun({
        id: 'r1',
        state: 'merged',
        admittedAt: baseStart,
        completedAt: new Date(Date.parse(baseStart) + 10 * 60 * 1000).toISOString(),
        metrics: { ...EMPTY_FACTORY_RUN_METRICS, agentFixes: 1, ciRed: 2 },
        reviews: [
          {
            sha: 's1',
            verdict: 'pass',
            summary: 'ok',
            findings: [],
            reviewedAt: baseStart,
          },
        ],
      }),
      makeRun({
        id: 'r2',
        state: 'waiting_human',
        admittedAt: baseStart,
        completedAt: null,
        metrics: { ...EMPTY_FACTORY_RUN_METRICS, agentFixes: 3, ciRed: 1 },
        reviews: [
          {
            sha: 's2',
            verdict: 'fail',
            summary: 'bug',
            findings: [{ severity: 'high', title: 'broken', path: 'a.ts' }],
            reviewedAt: baseStart,
          },
        ],
      }),
      makeRun({
        id: 'r3',
        state: 'merged',
        admittedAt: baseStart,
        completedAt: new Date(Date.parse(baseStart) + 20 * 60 * 1000).toISOString(),
        metrics: { ...EMPTY_FACTORY_RUN_METRICS, agentFixes: 0, ciRed: 0 },
        stepOptions: [
          {
            stepId: 'implement',
            threadId: 't-r3',
            provider: 'codex',
            model: 'gpt-5',
            effort: 'high',
            permissionMode: 'autoEdit',
            allowedTools: null,
            disallowedTools: null,
            thread: 'continue',
          },
          {
            stepId: 'address',
            threadId: 't-r3',
            provider: 'codex',
            model: 'gpt-5',
            effort: 'high',
            permissionMode: 'autoEdit',
            allowedTools: null,
            disallowedTools: null,
            thread: 'continue',
          },
        ],
        reviews: [
          {
            sha: 's3',
            verdict: 'pass',
            summary: 'ok',
            findings: [],
            reviewedAt: baseStart,
          },
        ],
      }),
    ];

    const timings = new Map<string, FactoryStepTiming[]>([
      ['r1', [timing('implement', baseStart, 120_000)]],
      ['r2', [timing('implement', baseStart, 240_000)]],
      ['r3', [timing('implement', baseStart, 60_000), timing('address', baseStart, 30_000)]],
    ]);

    const result = summarizeOutcomes(runs, timings, 30, NOW);
    expect(result.totalRuns).toBe(3);

    const sonnet = result.groups.find((g) => g.step === 'implement' && g.model === 'sonnet')!;
    expect(sonnet).toMatchObject({
      step: 'implement',
      provider: 'claude',
      model: 'sonnet',
      flowSource: 'repository',
      flowVersion: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
      runs: 2,
      firstReviewPassed: 1,
      firstReviewTotal: 2,
      firstReviewPassRate: 0.5,
      meanAgentFixes: 2,
      ciRedRounds: 3,
      mergedRuns: 1,
      medianStepDurationMs: 180_000,
      medianTimeToMergeMs: 10 * 60 * 1000,
      verdicts: null,
    });

    const codexImpl = result.groups.find((g) => g.step === 'implement' && g.model === 'gpt-5')!;
    expect(codexImpl).toMatchObject({
      step: 'implement',
      provider: 'codex',
      model: 'gpt-5',
      runs: 1,
      firstReviewPassed: 1,
      firstReviewTotal: 1,
      firstReviewPassRate: 1,
      meanAgentFixes: 0,
      ciRedRounds: 0,
      mergedRuns: 1,
      medianStepDurationMs: 60_000,
      medianTimeToMergeMs: 20 * 60 * 1000,
    });

    // Non-implementing agent step carries step duration only, not run-level figures.
    const codexAddress = result.groups.find((g) => g.step === 'address')!;
    expect(codexAddress).toMatchObject({
      step: 'address',
      provider: 'codex',
      model: 'gpt-5',
      runs: 1,
      firstReviewPassed: null,
      firstReviewTotal: 0,
      firstReviewPassRate: null,
      meanAgentFixes: null,
      ciRedRounds: null,
      mergedRuns: null,
      medianStepDurationMs: 30_000,
      medianTimeToMergeMs: null,
    });
  });

  test('separates runs by flow commit and by built-in build version', () => {
    const runs = [
      makeRun({ id: 'c1', flowSource: 'repository', flowCommit: 'commit-1' }),
      makeRun({ id: 'c2', flowSource: 'repository', flowCommit: 'commit-2' }),
      makeRun({
        id: 'b1',
        flowSource: 'built-in',
        flowCommit: null,
        flowBuildVersion: '0.1.0-build1',
      }),
    ];
    const result = summarizeOutcomes(runs, new Map(), 30, NOW);
    const implGroups = result.groups.filter((g) => g.step === 'implement');
    expect(implGroups.map((g) => [g.flowSource, g.flowVersion])).toEqual([
      ['built-in', '0.1.0-build1'],
      ['repository', 'commit-1'],
      ['repository', 'commit-2'],
    ]);
  });

  test('groups recorded role agents separately and leaves unrecorded roles under null', () => {
    const start = new Date(NOW - DAY).toISOString();
    const recorded = makeRun({
      id: 'rec',
      roleThreads: [
        {
          role: 'review',
          threadId: 'rev-1',
          startedAt: start,
          provider: 'claude',
          model: 'opus',
          effort: 'high',
        },
        {
          role: 'triage',
          threadId: 'tri-1',
          startedAt: start,
          provider: 'claude',
          model: 'haiku',
          effort: null,
        },
      ],
      triage: { decision: 'ready', at: start, threadId: 'tri-1' },
      reviews: [
        {
          sha: 's1',
          verdict: 'pass',
          summary: 'good',
          findings: [],
          reviewedAt: start,
          threadId: 'rev-1',
        },
      ],
    });
    const legacy = makeRun({
      id: 'old',
      roleThreads: [{ role: 'review', threadId: 'rev-old', startedAt: start }],
      triage: { decision: 'needs_info', at: start },
      reviews: [
        {
          sha: 's2',
          verdict: 'fail',
          summary: 'bad',
          findings: [{ severity: 'critical', title: 'crash', path: 'b.ts' }],
          reviewedAt: start,
          threadId: 'rev-old',
        },
      ],
    });

    const timings = new Map<string, FactoryStepTiming[]>([
      ['rec', [timing('review', start, 45_000), timing('triage', start, 15_000)]],
      ['old', [timing('review', start, 90_000)]],
    ]);

    const result = summarizeOutcomes([recorded, legacy], timings, 30, NOW);

    const recordedReview = result.groups.find((g) => g.step === 'review' && g.model === 'opus')!;
    expect(recordedReview).toMatchObject({
      provider: 'claude',
      model: 'opus',
      runs: 1,
      medianStepDurationMs: 45_000,
      verdicts: { pass: 1 },
      mergedRuns: null,
    });

    const unrecordedReview = result.groups.find((g) => g.step === 'review' && g.provider === null)!;
    expect(unrecordedReview).toMatchObject({
      provider: null,
      model: null,
      runs: 1,
      medianStepDurationMs: 90_000,
      verdicts: { fail: 1 },
    });

    const recordedTriage = result.groups.find((g) => g.step === 'triage' && g.model === 'haiku')!;
    expect(recordedTriage).toMatchObject({
      provider: 'claude',
      model: 'haiku',
      runs: 1,
      medianStepDurationMs: 15_000,
      verdicts: { ready: 1 },
    });

    const unrecordedTriage = result.groups.find((g) => g.step === 'triage' && g.provider === null)!;
    expect(unrecordedTriage).toMatchObject({
      provider: null,
      model: null,
      runs: 1,
      verdicts: { needs_info: 1 },
    });
  });
});

describe('readFactoryOutcomes', () => {
  beforeEach(async () => {
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
    testDb.db
      .insert(testDb.schema.factorySettings)
      .values({
        id: 'f1',
        projectId: 'p1',
        userId: 'alice',
        enabled: 1,
        createdAt: new Date(NOW - 5 * DAY).toISOString(),
        updatedAt: new Date(NOW - 5 * DAY).toISOString(),
      } as typeof testDb.schema.factorySettings.$inferInsert)
      .run();
  });

  test('reads runs and step journal timings for the factory within the window', async () => {
    const runs = createFactoryRunsRepository();
    const run = (
      await runs.start({ factoryId: 'f1', issueNumber: 42, threadIds: ['t1'], state: 'working' })
    )._unsafeUnwrap();
    (
      await runs.update(run.id, {
        flowSource: 'repository',
        flowCommit: 'abc1234',
        stepOptions: [
          {
            stepId: 'implement',
            threadId: 't1',
            provider: 'claude',
            model: 'sonnet',
            effort: null,
            permissionMode: 'autoEdit',
            allowedTools: null,
            disallowedTools: null,
            thread: 'continue',
          },
        ],
      })
    )._unsafeUnwrap();

    const { db, schema } = await import('../../../db/index.js');
    const startedAt = Date.now();
    const finishedAt = startedAt + 50_000;
    db.insert(schema.workflowNodeExecutions)
      .values({
        runId: run.id,
        nodeId: 'implement',
        visit: '1',
        attempt: 1,
        status: 'succeeded',
        startedAt,
        finishedAt,
      })
      .run();

    const result = (await readFactoryOutcomes('f1', { windowDays: 30 }))._unsafeUnwrap();
    expect(result.totalRuns).toBe(1);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      step: 'implement',
      provider: 'claude',
      model: 'sonnet',
      flowVersion: 'abc1234',
      runs: 1,
      medianStepDurationMs: 50_000,
    });
  });
});

describe('summarizeOutcomes cost (openspec factory-outcomes-over-time)', () => {
  test('runs that did not merge count toward the cost of a merged run', () => {
    const runs = [
      makeRun({ id: 'a' }),
      makeRun({ id: 'b' }),
      makeRun({ id: 'c', state: 'failed' }),
      makeRun({ id: 'd', state: 'stopped' }),
    ];
    const runCosts = new Map([
      ['a', 1],
      ['b', 1],
      ['c', 2],
      ['d', 4],
    ]);
    const result = summarizeOutcomes(runs, new Map(), 30, NOW, undefined, { runCosts });
    const implement = result.groups.find((g) => g.step === 'implement')!;
    expect(implement).toMatchObject({
      costTotalUsd: 8,
      costMeanUsd: 2,
      costPerMergedRunUsd: 4,
      withCost: 4,
    });
  });

  test('no merged run: cost per merged run is not available', () => {
    const runs = [makeRun({ id: 'a', state: 'failed' }), makeRun({ id: 'b' })];
    const result = summarizeOutcomes(runs, new Map(), 30, NOW, undefined, {
      runCosts: new Map([
        ['a', 3],
        ['b', null],
      ]),
    });
    expect(result.groups[0]).toMatchObject({
      costTotalUsd: 3,
      costPerMergedRunUsd: null,
      withCost: 1,
    });
  });

  test('a role group shows the total and mean cost of its threads', () => {
    const roleThreads = (id: string) => [
      {
        role: 'review' as const,
        threadId: `rev-${id}`,
        startedAt: '',
        provider: 'claude',
        model: 'opus',
      },
    ];
    const runs = [
      makeRun({ id: 'a', roleThreads: roleThreads('a') }),
      makeRun({ id: 'b', roleThreads: roleThreads('b') }),
    ];
    const result = summarizeOutcomes(runs, new Map(), 30, NOW, undefined, {
      threadCosts: new Map([
        ['rev-a', 0.2],
        ['rev-b', 0.4],
      ]),
    });
    const review = result.groups.find((g) => g.step === 'review')!;
    expect(review.costTotalUsd).toBeCloseTo(0.6);
    expect(review.costMeanUsd).toBeCloseTo(0.3);
    expect(review.costPerMergedRunUsd).toBeNull();
    expect(review.withCost).toBe(2);
  });
});

describe('summarizeOutcomes merge durability (openspec factory-outcomes-over-time)', () => {
  test('10 merged runs: 6 held, 1 reopened, 1 follow-up, 2 watching', () => {
    const runs = Array.from({ length: 10 }, (_, i) => makeRun({ id: `r${i}` }));
    const outcomes = [
      ...Array.from({ length: 6 }, () => ({ state: 'held' as const, signal: null })),
      { state: 'regressed' as const, signal: 'reopened' as const },
      { state: 'regressed' as const, signal: 'follow_up' as const },
      { state: 'watching' as const, signal: null },
      { state: 'watching' as const, signal: null },
    ];
    const mergeChecks = new Map(runs.map((run, i) => [run.id, outcomes[i]!]));
    const [group] = summarizeOutcomes(runs, new Map(), 30, NOW, undefined, { mergeChecks }).groups;
    expect(group!.durability).toEqual({
      watching: 2,
      held: 6,
      reverted: 0,
      reopened: 1,
      followUp: 1,
      heldShare: 0.75,
    });
  });

  test('a group without any watched merge has no durability figures', () => {
    const [group] = summarizeOutcomes([makeRun({ id: 'a' })], new Map(), 30, NOW).groups;
    expect(group!.durability).toBeUndefined();
  });
});

describe('summarizeOutcomes scores by graded outcome (openspec factory-outcomes-over-time)', () => {
  test('8 of 10 merged runs and 1 of 4 failed runs, never added together', () => {
    const merged = Array.from({ length: 10 }, (_, i) => makeRun({ id: `m${i}` }));
    const failed = Array.from({ length: 4 }, (_, i) => makeRun({ id: `f${i}`, state: 'failed' }));
    const score = (runId: string, passed: boolean, gradedState: 'merged' | 'failed') => ({
      id: `s-${runId}`,
      runId,
      factoryId: 'f',
      scorerName: 'fixes-issue',
      scorerCommit: null,
      state: 'scored' as const,
      label: passed ? 'fixed' : 'not-fixed',
      score: passed ? 1 : 0,
      passed,
      rationale: null,
      threadId: null,
      gradedState,
      createdAt: '',
      scoredAt: null,
    });
    const scores = new Map([
      ...merged.map((run, i) => [run.id, [score(run.id, i < 8, 'merged')]] as const),
      ...failed.map((run, i) => [run.id, [score(run.id, i < 1, 'failed')]] as const),
    ]);
    const [group] = summarizeOutcomes([...merged, ...failed], new Map(), 30, NOW, scores).groups;
    expect(group!.scores).toEqual([
      {
        scorerName: 'fixes-issue',
        scored: 10,
        passed: 8,
        passRate: 0.8,
        notMerged: { scored: 4, passed: 1, passRate: 0.25 },
      },
    ]);
  });
});
