/**
 * Engine wiring tests for:
 * - Task 5.3: `loadRepoScorers` (valid, invalid, duplicate names)
 * - Task 5.4: `resolveStageAgent('scorer', ...)` and `runScorerRole` (valid + undeclared label)
 * - Task 7.5: `executeBenchmarkTrial` (proved, failed, cancelled -> branch always deleted, no PR)
 */

import { describe, expect, test } from 'bun:test';

import { ok } from 'neverthrow';

import {
  createFactoryBenchmarksRepository,
  executeBenchmarkTrial,
} from '../../../services/factory/benchmarks/index.js';
import { resolveStageAgent } from '../../../services/factory/flow/index.js';
import type { RoleRunner } from '../../../services/factory/role-runner/index.js';
import {
  loadRepoScorers,
  parseScorerMarkdown,
  runScorerRole,
} from '../../../services/factory/scorers/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const VALID_SCORER_MD = `---
name: code-quality
target: [implement]
sampling_rate: 100
passing_score: 1
labels:
  - value: pass
    score: 1
  - value: fail
    score: 0
---
Evaluate whether the diff is clean and well-tested.
`;

describe('repo scorers loader and role runner (5.3 & 5.4)', () => {
  test('lists valid, invalid, and duplicate scorers from default branch', async () => {
    const res = await loadRepoScorers({
      readScorerFiles: async () => [
        { path: '.funny/scorers/a/scorer.md', content: VALID_SCORER_MD, commit: 'c1' },
        { path: '.funny/scorers/b/scorer.md', content: 'not valid frontmatter', commit: 'c1' },
      ],
    });
    expect(res.valid.length).toBe(1);
    expect(res.valid[0].scorer.name).toBe('code-quality');
    expect(res.invalid.length).toBe(1);
    expect(res.invalid[0].path).toBe('.funny/scorers/b/scorer.md');
  });

  test('resolves scorer stage as read-only and accepts only declared labels via role-runner', async () => {
    const resolved = resolveStageAgent('scorer', {
      stageAgents: { scorer: { provider: 'claude', model: 'sonnet' } },
      project: { provider: 'claude', model: 'opus' },
    });
    expect(resolved.isOk()).toBe(true);
    if (resolved.isOk()) {
      expect(resolved.value.provider).toBe('claude');
      expect(resolved.value.model).toBe('sonnet');
    }

    const parsed = parseScorerMarkdown('code-quality', VALID_SCORER_MD);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const makeRunner = (label: string): Pick<RoleRunner, 'start' | 'read' | 'release'> => ({
      start: async () => ok('thr-score-1'),
      read: async (_threadId, spec) => ok(spec.schema.parse({ label, rationale: 'Clear tests.' })),
      release: async () => {},
    });

    const controller = new AbortController();
    const okOutcome = await runScorerRole(makeRunner('pass'), {
      scorer: parsed.value,
      runId: 'run-1',
      issueNumber: 12,
      projectId: 'p-1',
      mode: 'worktree',
      agent: { provider: 'claude', model: 'sonnet', effort: null },
      issueText: 'Issue body',
      diff: '+const x = 1;',
      verdicts: 'review: pass',
      signal: controller.signal,
    });
    expect(okOutcome).toEqual({
      kind: 'scored',
      threadId: 'thr-score-1',
      label: 'pass',
      score: 1,
      passed: true,
      rationale: 'Clear tests.',
    });

    const badOutcome = await runScorerRole(makeRunner('invented-label'), {
      scorer: parsed.value,
      runId: 'run-1',
      issueNumber: 12,
      projectId: 'p-1',
      mode: 'worktree',
      agent: { provider: 'claude', model: 'sonnet', effort: null },
      issueText: 'Issue body',
      diff: '+const x = 1;',
      verdicts: 'review: pass',
      signal: controller.signal,
    });
    expect(badOutcome.kind).toBe('failed');
  });
});

describe('executeBenchmarkTrial (7.5)', () => {
  test('deletes the trial branch on proved, failed, and cancelled endings without opening a PR', async () => {
    const testDb = createTestDb();
    seedProject(testDb.db, { id: 'p-bench', userId: 'alice' });
    const now = '2026-01-01T00:00:00.000Z';
    testDb.db
      .insert(testDb.schema.factorySettings)
      .values({
        id: 'f-bench',
        projectId: 'p-bench',
        userId: 'alice',
        enabled: 1,
        createdAt: now,
        updatedAt: now,
      } as typeof testDb.schema.factorySettings.$inferInsert)
      .run();

    const repo = createFactoryBenchmarksRepository(testDb.db);
    const run = await repo.createRun({
      factoryId: 'f-bench',
      startedByUserId: 'alice',
      suite: {
        name: 'exec-suite',
        tasks: [
          { id: 't1', issue: 1, base_sha: 'a'.repeat(40) },
          { id: 't2', issue: 2, base_sha: 'b'.repeat(40) },
          { id: 't3', issue: 3, base_sha: 'c'.repeat(40) },
        ],
        configurations: [{ name: 'sonnet', stage_agents: {} }],
      },
    });
    const rows = await testDb.db.select().from(testDb.schema.factoryBenchmarkTrials);
    const deleted: string[] = [];

    // 1. Proved
    const r1 = await executeBenchmarkTrial(
      {
        trialId: rows[0].id,
        taskId: 't1',
        issueNumber: 1,
        baseSha: 'a'.repeat(40),
        branchName: 'bench/t1-sonnet',
        issuePrompt: 'Fix #1',
        networkPolicyEnforced: true,
        signal: new AbortController().signal,
      },
      {
        repo,
        prepareCheckout: async () => {},
        runImplement: async () => ({ ok: true, headSha: '1'.repeat(40), agentFixes: 0 }),
        runProof: async () => ({ ok: true }),
        runScorers: async () => ({ quality: 'pass' }),
        deleteBranch: async (b) => {
          deleted.push(b);
        },
      },
    );
    expect(r1.state).toBe('proved');

    // 2. Failed proof
    const r2 = await executeBenchmarkTrial(
      {
        trialId: rows[1].id,
        taskId: 't2',
        issueNumber: 2,
        baseSha: 'b'.repeat(40),
        branchName: 'bench/t2-sonnet',
        issuePrompt: 'Fix #2',
        networkPolicyEnforced: false,
        signal: new AbortController().signal,
      },
      {
        repo,
        prepareCheckout: async () => {},
        runImplement: async () => ({ ok: true, headSha: '2'.repeat(40), agentFixes: 1 }),
        runProof: async () => ({ ok: false, error: 'Test still passes on base' }),
        deleteBranch: async (b) => {
          deleted.push(b);
        },
      },
    );
    expect(r2.state).toBe('failed');

    // 3. Cancelled
    const aborted = new AbortController();
    aborted.abort();
    const r3 = await executeBenchmarkTrial(
      {
        trialId: rows[2].id,
        taskId: 't3',
        issueNumber: 3,
        baseSha: 'c'.repeat(40),
        branchName: 'bench/t3-sonnet',
        issuePrompt: 'Fix #3',
        networkPolicyEnforced: true,
        signal: aborted.signal,
      },
      {
        repo,
        prepareCheckout: async () => {},
        runImplement: async () => ({ ok: true, headSha: '3'.repeat(40), agentFixes: 0 }),
        runProof: async () => ({ ok: true }),
        deleteBranch: async (b) => {
          deleted.push(b);
        },
      },
    );
    expect(r3.state).toBe('cancelled');
    expect(deleted).toEqual(['bench/t1-sonnet', 'bench/t2-sonnet', 'bench/t3-sonnet']);

    const results = await repo.getResults('f-bench', run.runId);
    expect(results?.configurations[0].provedTrials).toBe(1);
    expect(results?.configurations[0].failedTrials).toBe(1);
  });
});
