/**
 * Scoring live runs on the watcher's ticks (openspec factory-outcomes-over-time,
 * D7/D8): the selection of the next run, and the sweep over a fake role runner
 * on the migrated test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import type { FactoryScorerDefinition } from '@funny/shared/contracts/factory-scorers';
import { roleInputsProblem } from '@funny/shared/role-inputs';
import { ok, err } from 'neverthrow';

import { parseRoleResult } from '../../../services/factory/role-runner/index.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/index.js';
import { createFactoryScoresRepository } from '../../../services/factory/scorers/index.js';
import {
  NO_PULL_REQUEST_DIFF,
  scorerOutputSchema,
} from '../../../services/factory/scorers/run-scorer-role.js';
import { nextScoreDue } from '../../../services/factory/scorers/score-selection.js';
import {
  sweepScores,
  type ScorerSweepDeps,
  type SweepRun,
} from '../../../services/factory/scorers/scorer-sweep.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

const scorer = (over: Partial<FactoryScorerDefinition> = {}): FactoryScorerDefinition => ({
  name: 'fixes-issue',
  slug: 'fixes-issue',
  target: 'run',
  labels: [
    { value: 'fixed', score: 1 },
    { value: 'not-fixed', score: 0 },
  ],
  passing_score: 1,
  sampling_rate: 100,
  outcomes: ['merged'],
  rubric: 'Did it fix the issue?',
  ...over,
});

const sweepRun = (id: string, state: string, endedHoursAgo: number): SweepRun => ({
  id,
  state,
  completedAt: ago(endedHoursAgo),
  steps: ['implement'],
  issueNumber: 7,
  failureReason: null,
  diff: NO_PULL_REQUEST_DIFF,
  verdicts: '[]',
});

describe('nextScoreDue', () => {
  test('a scorer without declared outcomes does not grade a failed run', () => {
    const due = nextScoreDue({
      runs: [sweepRun('r1', 'failed', 30)],
      scorers: [scorer()],
      scores: new Map(),
      now: NOW,
    });
    expect(due).toBeNull();
  });

  test('a failed run is graded once it stayed failed for 24 hours, not before', () => {
    const failed = scorer({ outcomes: ['merged', 'failed'] });
    const early = nextScoreDue({
      runs: [sweepRun('r1', 'failed', 2)],
      scorers: [failed],
      scores: new Map(),
      now: NOW,
    });
    expect(early).toBeNull();
    const due = nextScoreDue({
      runs: [sweepRun('r1', 'failed', 25)],
      scorers: [failed],
      scores: new Map(),
      now: NOW,
    });
    expect(due?.gradedState).toBe('failed');
  });

  test('a failed run that later merges is graded again for merged', () => {
    const both = scorer({ outcomes: ['merged', 'failed'] });
    const scored = {
      scorerName: 'fixes-issue',
      gradedState: 'failed' as const,
    } as Parameters<typeof nextScoreDue>[0]['scores'] extends ReadonlyMap<string, infer R>
      ? R extends readonly (infer S)[]
        ? S
        : never
      : never;
    const due = nextScoreDue({
      runs: [sweepRun('r1', 'merged', 1)],
      scorers: [both],
      scores: new Map([['r1', [scored]]]),
      now: NOW,
    });
    expect(due?.gradedState).toBe('merged');
  });

  test('runs older than 14 days are not graded', () => {
    expect(
      nextScoreDue({
        runs: [sweepRun('r1', 'merged', 15 * 24)],
        scorers: [scorer()],
        scores: new Map(),
        now: NOW,
      }),
    ).toBeNull();
  });
});

// ── The sweep on the migrated test DB ─────────────────────────────────────

let runIds: string[];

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
  const stamp = new Date().toISOString();
  testDb.db
    .insert(testDb.schema.factorySettings)
    .values({
      id: 'f1',
      projectId: 'p1',
      userId: 'alice',
      enabled: 1,
      createdAt: stamp,
      updatedAt: stamp,
    } as typeof testDb.schema.factorySettings.$inferInsert)
    .run();
  const runs = createFactoryRunsRepository();
  runIds = [];
  for (const issue of [1, 2]) {
    runIds.push(
      (
        await runs.start({ factoryId: 'f1', issueNumber: issue, threadIds: [], state: 'merged' })
      )._unsafeUnwrap().id,
    );
  }
});

function fakeRoles() {
  const started: RoleRequestLike[] = [];
  const answers = new Map<string, { label: string; rationale: string } | 'running'>();
  const released: string[] = [];
  const roles: ScorerSweepDeps['roles'] = {
    start: async (request) => {
      started.push(request as RoleRequestLike);
      const id = `score-${started.length}`;
      answers.set(id, 'running');
      return ok(id);
    },
    poll: async (threadId) => {
      const answer = answers.get(threadId);
      if (!answer) return { kind: 'missing' };
      if (answer === 'running') return { kind: 'running' };
      return { kind: 'answer', value: answer } as never;
    },
    release: async (threadId) => {
      released.push(threadId);
    },
  };
  return { roles, started, answers, released };
}

interface RoleRequestLike {
  prompt?: string;
  roleInputs?: Record<string, string>;
}

function depsFor(roles: ScorerSweepDeps['roles'], over: Partial<ScorerSweepDeps> = {}) {
  const deps: ScorerSweepDeps = {
    factoryId: 'f1',
    projectId: 'p1',
    mode: 'worktree',
    scores: createFactoryScoresRepository({ now: () => new Date(NOW) }),
    roles,
    scorers: async () => [{ scorer: scorer(), commit: 'c1' }],
    endedRuns: async () => runIds.map((id, i) => sweepRun(id, 'merged', 2 + i)),
    agent: async () => ok({ provider: 'claude', model: 'sonnet' } as never),
    issueText: async () => 'Issue text',
    paused: false,
    now: () => NOW,
    ...over,
  };
  return deps;
}

describe('sweepScores', () => {
  test('two due runs: the second thread starts after the first answered', async () => {
    const fake = fakeRoles();
    const deps = depsFor(fake.roles);
    expect(await sweepScores(deps)).toBe('started');
    expect(fake.started[0]?.roleInputs).toMatchObject({
      'outcome.md': 'merged',
      'diff.md': NO_PULL_REQUEST_DIFF,
    });
    // The runner refuses any other name, and the thread never starts.
    expect(roleInputsProblem(fake.started[0]!.roleInputs!)).toBeNull();
    // An answer in the form the prompt shows is one the reader reads: a
    // scoring thread is never asked again, so an unfenced answer was lost.
    expect(parseRoleResult(scorerOutputSchema, fake.started[0]!.prompt ?? null).isOk()).toBe(true);
    // Still running: no second thread.
    expect(await sweepScores(deps)).toBe('waiting');
    expect(fake.started).toHaveLength(1);
    fake.answers.set('score-1', { label: 'fixed', rationale: 'ok' });
    expect(await sweepScores(deps)).toBe('scored');
    expect(fake.released).toEqual(['score-1']);
    expect(await sweepScores(deps)).toBe('started');
    expect(fake.started).toHaveLength(2);
    const scores = (await deps.scores.listForRuns(runIds))._unsafeUnwrap();
    expect(scores.get(runIds[1]!)?.[0]).toMatchObject({ state: 'scored', passed: true });
  });

  test('a restart adopts the stored thread instead of starting another', async () => {
    const fake = fakeRoles();
    await sweepScores(depsFor(fake.roles));
    // A new process: a new sweep with the same store reads the claim and its thread.
    fake.answers.set('score-1', { label: 'not-fixed', rationale: 'no' });
    expect(await sweepScores(depsFor(fake.roles))).toBe('scored');
    expect(fake.started).toHaveLength(1);
  });

  test('a paused enabler starts nothing', async () => {
    const fake = fakeRoles();
    expect(await sweepScores(depsFor(fake.roles, { paused: true }))).toBe('paused');
    expect(fake.started).toHaveLength(0);
  });

  test('a thread that cannot start is a failed score, never retried', async () => {
    const fake = fakeRoles();
    const deps = depsFor({ ...fake.roles, start: async () => err('runner offline') });
    expect(await sweepScores(deps)).toBe('failed');
    const scores = (await deps.scores.listForRuns(runIds))._unsafeUnwrap();
    // The oldest ended run (the second, 3 hours ago) was taken first.
    expect(scores.get(runIds[1]!)?.[0]).toMatchObject({ state: 'failed' });
    // The next tick takes the other run, not this one again.
    expect(await sweepScores(depsFor(fake.roles))).toBe('started');
    expect(fake.started).toHaveLength(1);
  });

  test('two processes claim one score', async () => {
    const one = fakeRoles();
    const two = fakeRoles();
    const results = await Promise.all([
      sweepScores(
        depsFor(one.roles, { endedRuns: async () => [sweepRun(runIds[0]!, 'merged', 2)] }),
      ),
      sweepScores(
        depsFor(two.roles, { endedRuns: async () => [sweepRun(runIds[0]!, 'merged', 2)] }),
      ),
    ]);
    expect(one.started.length + two.started.length).toBe(1);
    expect(results).toContain('started');
  });
});
