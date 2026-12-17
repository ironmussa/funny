/**
 * Scores keyed by the run outcome they graded (openspec
 * factory-outcomes-over-time, D8): the scorer's `outcomes` field and the
 * store's claim per (run, scorer, graded outcome).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { createFactoryRunsRepository } from '../../../services/factory/runs/index.js';
import { createFactoryScoresRepository } from '../../../services/factory/scorers/index.js';
import { parseScorerMarkdown } from '../../../services/factory/scorers/parse-scorer.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const scorerFile = (extra = '') => `---
name: fixes-issue
target: run
labels:
  - value: fixed
    score: 1
  - value: not-fixed
    score: 0
passing_score: 1
sampling_rate: 100
${extra}---
Did the change fix the issue?
`;

describe('scorer outcomes', () => {
  test('a scorer that declares none grades merged runs only', () => {
    const parsed = parseScorerMarkdown('fixes-issue', scorerFile());
    expect(parsed.ok && parsed.value.outcomes).toEqual(['merged']);
  });

  test('a scorer may declare failed and stopped runs', () => {
    const parsed = parseScorerMarkdown('fixes-issue', scorerFile('outcomes: [merged, failed]\n'));
    expect(parsed.ok && parsed.value.outcomes).toEqual(['merged', 'failed']);
  });

  test('an outcome outside merged, failed, stopped and no_change makes the scorer invalid', () => {
    const parsed = parseScorerMarkdown('fixes-issue', scorerFile('outcomes: [done]\n'));
    expect(parsed.ok).toBe(false);
  });
});

describe('scores by graded outcome', () => {
  let runId: string;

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
    const now = new Date().toISOString();
    testDb.db
      .insert(testDb.schema.factorySettings)
      .values({
        id: 'f1',
        projectId: 'p1',
        userId: 'alice',
        enabled: 1,
        createdAt: now,
        updatedAt: now,
      } as typeof testDb.schema.factorySettings.$inferInsert)
      .run();
    runId = (
      await createFactoryRunsRepository().start({
        factoryId: 'f1',
        issueNumber: 3,
        threadIds: [],
        state: 'merged',
      })
    )._unsafeUnwrap().id;
  });

  test('a run gets one score per graded outcome; a claim without one is merged', async () => {
    const store = createFactoryScoresRepository();
    const base = { runId, factoryId: 'f1', scorerName: 'fixes-issue', scorerCommit: 'c' };
    expect((await store.claim({ ...base, gradedState: 'failed' }))._unsafeUnwrap()).toBe(true);
    expect((await store.claim({ ...base, gradedState: 'failed' }))._unsafeUnwrap()).toBe(false);
    expect((await store.claim(base))._unsafeUnwrap()).toBe(true);
    const scores = (await store.listForRuns([runId]))._unsafeUnwrap().get(runId) ?? [];
    expect(scores.map((score) => score.gradedState).sort()).toEqual(['failed', 'merged']);
  });

  test('a claim stores its thread, and a settled score is never written again', async () => {
    const store = createFactoryScoresRepository();
    const key = { runId, scorerName: 'fixes-issue', gradedState: 'merged' as const };
    await store.claim({ ...key, factoryId: 'f1', scorerCommit: null });
    expect((await store.attachThread(key, 't-score'))._unsafeUnwrap()).toBe(true);
    expect((await store.claimedOf('f1'))._unsafeUnwrap()[0]?.threadId).toBe('t-score');
    const score = { label: 'fixed', score: 1, passed: true, rationale: 'ok', threadId: 't-score' };
    expect((await store.recordScore({ ...key, ...score }))._unsafeUnwrap()).toBe(true);
    expect(
      (await store.recordFailed({ ...key, rationale: 'late', threadId: null }))._unsafeUnwrap(),
    ).toBe(false);
    expect((await store.claimedOf('f1'))._unsafeUnwrap()).toEqual([]);
  });
});

describe('the scorer guide', () => {
  test('both of its sample scorers parse', async () => {
    const guide = await Bun.file(
      new URL('../../../../../../docs/guides/factory-scorers.md', import.meta.url),
    ).text();
    const samples = [...guide.matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]!);
    expect(samples).toHaveLength(2);
    for (const sample of samples) {
      const parsed = parseScorerMarkdown('sample', sample);
      expect(parsed.ok).toBe(true);
    }
  });
});
