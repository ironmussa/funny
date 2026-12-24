/**
 * Scorers tests (openspec factory-definition-and-measurement, tasks 5.1, 5.2,
 * 5.5, 5.6, 5.7, 5.8): rubric parser, atomic claim, deterministic sampling,
 * daily cap, outcome breakdown columns, and guide sample validation.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EMPTY_FACTORY_RUN_METRICS } from '@funny/shared/contracts/factory';
import type { FactoryScorerDefinition } from '@funny/shared/contracts/factory-scorers';

import { summarizeOutcomes, type OutcomeRun } from '../../../services/factory/outcomes/index.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/index.js';
import {
  createFactoryScoresRepository,
  findDuplicateScorerNames,
  gradeScorerAnswer,
  parseScorerMarkdown,
  planScorerSweep,
  shouldSampleRun,
} from '../../../services/factory/scorers/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const REPO = join(import.meta.dir, '../../../../../..');

/** The scorer files the guide shows. */
function guideSamples(): string[] {
  const md = readFileSync(join(REPO, 'docs/guides/factory-scorers.md'), 'utf8');
  return [...md.matchAll(/```markdown\n([\s\S]*?)```/g)].map((match) => match[1]!);
}

const VALID_SCORER_MD = `---
name: code-quality
target: [implement]
labels:
  - value: good
    score: 1
  - value: poor
    score: 0
passing_score: 1
sampling_rate: 100
---

Check code clarity and tests.
`;

describe('parseScorerMarkdown', () => {
  test('parses a valid scorer file and grades declared vs undeclared labels', () => {
    const parsed = parseScorerMarkdown('code-quality', VALID_SCORER_MD);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(gradeScorerAnswer(parsed.value, { label: 'good', rationale: 'clean' })).toEqual({
      ok: true,
      label: 'good',
      score: 1,
      passed: true,
      rationale: 'clean',
    });
    expect(gradeScorerAnswer(parsed.value, { label: 'poor', rationale: 'noisy' })).toEqual({
      ok: true,
      label: 'poor',
      score: 0,
      passed: false,
      rationale: 'noisy',
    });
    const invalid = gradeScorerAnswer(parsed.value, { label: 'maybe' });
    expect(invalid.ok).toBe(false);
  });

  test('refuses labels that cannot fail, empty rubrics, and detects duplicate names', () => {
    const cannotFail = parseScorerMarkdown(
      'always-pass',
      `---
name: always-pass
target: run
labels:
  - value: a
    score: 1
  - value: b
    score: 2
passing_score: 1
sampling_rate: 100
---

Rubric body.
`,
    );
    expect(cannotFail.ok).toBe(false);

    const emptyBody = parseScorerMarkdown(
      'empty',
      `---
name: empty
target: run
labels:
  - value: pass
    score: 1
  - value: fail
    score: 0
passing_score: 1
sampling_rate: 50
---
`,
    );
    expect(emptyBody.ok).toBe(false);

    const one = parseScorerMarkdown('a', VALID_SCORER_MD);
    expect(one.ok).toBe(true);
    if (one.ok) {
      expect(findDuplicateScorerNames([one.value, { ...one.value, slug: 'b' }])).toEqual([
        'code-quality',
      ]);
    }
  });

  test('every sample in docs/guides/factory-scorers.md passes the parser', () => {
    const samples = guideSamples();
    expect(samples.length).toBeGreaterThanOrEqual(3);
    for (const sample of samples) expect(parseScorerMarkdown('sample', sample).ok).toBe(true);
  });

  test("this repository's issue-resolved scorer is valid, and is the guide's first example", () => {
    const file = readFileSync(join(REPO, '.funny/scorers/issue-resolved/scorer.md'), 'utf8');
    const parsed = parseScorerMarkdown('issue-resolved', file);
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    expect(parsed.value).toMatchObject({ target: 'run', outcomes: ['merged'], sampling_rate: 100 });
    const passed = parsed.value.labels.map((label) => {
      const graded = gradeScorerAnswer(parsed.value, { label: label.value });
      return [label.value, graded.ok && graded.passed];
    });
    expect(passed).toEqual([
      ['solved', true],
      ['partly', false],
      ['cannot-tell', false],
      ['not-solved', false],
    ]);
    expect(guideSamples()[0]?.trim()).toBe(file.trim());
  });
});

describe('deterministic sampling and sweep cap', () => {
  test('rate 0 never samples, rate 100 always samples, and mid-rate is stable across calls', () => {
    expect(shouldSampleRun('run-1', 'quality', 0)).toBe(false);
    expect(shouldSampleRun('run-1', 'quality', 100)).toBe(true);
    const first = shouldSampleRun('run-42', 'quality', 50);
    expect(shouldSampleRun('run-42', 'quality', 50)).toBe(first);
  });

  test('enforces daily cap and marks excess scorers as notSampled', () => {
    const parsed = parseScorerMarkdown('q', VALID_SCORER_MD);
    if (!parsed.ok) throw new Error('expected valid');
    const s1: FactoryScorerDefinition = parsed.value;
    const s2: FactoryScorerDefinition = { ...parsed.value, name: 'second', slug: 's2' };

    const plan = planScorerSweep({
      runId: 'run-1',
      executedSteps: new Set(['implement']),
      scorers: [s1, s2],
      claimedToday: 19,
      dailyCap: 20,
    });
    expect(plan.toScore.map((s) => s.name)).toEqual(['code-quality']);
    expect(plan.notSampled.map((s) => s.name)).toEqual(['second']);
  });
});

describe('factory_scores store & outcome breakdown integration', () => {
  let runId = '';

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
    const runs = createFactoryRunsRepository();
    const run = (
      await runs.start({ factoryId: 'f1', issueNumber: 10, threadIds: ['t1'], state: 'merged' })
    )._unsafeUnwrap();
    runId = run.id;
  });

  test('two concurrent claims start only one scorer, and a failing score never alters the merged run', async () => {
    const store = createFactoryScoresRepository();
    const [a, b] = await Promise.all([
      store.claim({ runId, factoryId: 'f1', scorerName: 'code-quality', scorerCommit: 'sha1' }),
      store.claim({ runId, factoryId: 'f1', scorerName: 'code-quality', scorerCommit: 'sha1' }),
    ]);
    expect([a._unsafeUnwrap(), b._unsafeUnwrap()].filter(Boolean)).toHaveLength(1);

    (
      await store.recordScore({
        runId,
        scorerName: 'code-quality',
        label: 'poor',
        score: 0,
        passed: false,
        rationale: 'weak tests',
        threadId: 'score-thread-1',
      })
    )._unsafeUnwrap();

    // Failing score leaves the merged run untouched.
    const runs = createFactoryRunsRepository();
    const after = (await runs.get(runId))._unsafeUnwrap();
    expect(after?.state).toBe('merged');

    // Outcome breakdown carries the scorer summary.
    const scoresMap = (await store.listForRuns([runId]))._unsafeUnwrap();
    const now = Date.now();
    const runObj: OutcomeRun = {
      id: runId,
      state: 'merged',
      startedAt: new Date(now - 60_000).toISOString(),
      admittedAt: new Date(now - 60_000).toISOString(),
      completedAt: new Date(now - 10_000).toISOString(),
      flowSource: 'repository',
      flowCommit: 'sha1',
      flowBuildVersion: null,
      metrics: { ...EMPTY_FACTORY_RUN_METRICS },
      reviews: [],
      triage: null,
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
      roleThreads: [],
    };
    const breakdown = summarizeOutcomes([runObj], new Map(), 30, now, scoresMap);
    expect(breakdown.groups[0]?.scores).toEqual([
      { scorerName: 'code-quality', scored: 1, passed: 0, passRate: 0 },
    ]);
  });
});
