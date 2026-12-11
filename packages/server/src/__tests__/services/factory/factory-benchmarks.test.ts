/**
 * Tests for Group 7 — benchmark suite schema/parser, CAS trial store,
 * trial limit & cancel port checks, leakage-prevention comment filter,
 * live-run admission priority, result aggregation, and docs sample validation.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { okAsync } from 'neverthrow';

import {
  allocateFactorySlots,
  buildTrialIssuePrompt,
  checkBenchmarkTrialLimit,
  createFactoryBenchmarksRepository,
  filterIssueCommentsBeforeRun,
  parseBenchmarkSuiteYaml,
} from '../../../services/factory/benchmarks/index.js';
import { benchmarkPortMethods } from '../../../trpc/ports/factory-port-benchmarks.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

function seedFactory(
  testDb: ReturnType<typeof createTestDb>,
  id: string,
  projectId: string,
  userId: string,
) {
  seedProject(testDb.db, { id: projectId, userId });
  const now = '2026-01-01T00:00:00.000Z';
  testDb.db
    .insert(testDb.schema.factorySettings)
    .values({
      id,
      projectId,
      userId,
      enabled: 1,
      createdAt: now,
      updatedAt: now,
    } as typeof testDb.schema.factorySettings.$inferInsert)
    .run();
  return id;
}

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

const SAMPLE_SUITE = {
  name: 'core-regressions',
  tasks: [
    { id: 't1', issue: 10, base_sha: SHA_A },
    { id: 't2', issue: 20, base_sha: SHA_B },
  ],
  configurations: [
    {
      name: 'sonnet',
      stage_agents: { implement: { provider: 'claude' as const, model: 'sonnet' } },
    },
    { name: 'opus', stage_agents: { implement: { provider: 'claude' as const, model: 'opus' } } },
  ],
};

describe('parseBenchmarkSuiteYaml', () => {
  test('accepts a valid suite and rejects short SHAs or duplicate configuration names', () => {
    const valid = parseBenchmarkSuiteYaml(`
name: sample
tasks:
  - id: fix-1
    issue: 12
    base_sha: "${SHA_A}"
configurations:
  - name: cfg-a
    stage_agents:
      implement:
        provider: claude
        model: sonnet
`);
    expect(valid.ok).toBe(true);

    const shortSha = parseBenchmarkSuiteYaml(`
name: bad-sha
tasks:
  - id: fix-1
    issue: 12
    base_sha: "abc1234"
configurations:
  - name: cfg-a
    stage_agents: {}
`);
    expect(shortSha.ok).toBe(false);

    const dupConfig = parseBenchmarkSuiteYaml(`
name: dup-cfg
tasks:
  - id: fix-1
    issue: 12
    base_sha: "${SHA_A}"
configurations:
  - name: same
    stage_agents: {}
  - name: same
    stage_agents: {}
`);
    expect(dupConfig.ok).toBe(false);
  });

  test('docs/guides/factory-benchmarks.md sample suite passes the parser', () => {
    const guide = readFileSync(
      join(import.meta.dir, '../../../../../../docs/guides/factory-benchmarks.md'),
      'utf8',
    );
    const match = /```yaml\n([\s\S]*?)```/.exec(guide);
    expect(match).not.toBeNull();
    const parsed = parseBenchmarkSuiteYaml(match?.[1] ?? '');
    expect(parsed.ok).toBe(true);
  });
});

describe('createFactoryBenchmarksRepository & port', () => {
  test('transitions trials by CAS, aggregates results, and cancels mid-run', async () => {
    const testDb = createTestDb();
    const factoryId = seedFactory(testDb, 'f-1', 'proj-1', 'user-1');
    const repo = createFactoryBenchmarksRepository(testDb.db);

    const created = await repo.createRun({
      factoryId,
      startedByUserId: 'user-1',
      suite: SAMPLE_SUITE,
    });
    expect(created.totalTrials).toBe(4);
    expect(created.lowSampleNote).toBe(true);
    expect(created.state).toBe('running');

    // Start and finish trials via DB rows
    const rows = await testDb.db.select().from(testDb.schema.factoryBenchmarkTrials);
    expect(rows.length).toBe(4);

    // CAS queued -> running succeeds once, second attempt returns false
    expect(await repo.startTrial(rows[0].id, 'bench/t1-sonnet')).toBe(true);
    expect(await repo.startTrial(rows[0].id, 'bench/t1-sonnet')).toBe(false);

    expect(
      await repo.finishTrial(rows[0].id, {
        state: 'proved',
        durationMs: 120_000,
        agentFixes: 1,
        networkPolicyEnforced: true,
        scorerLabels: { quality: 'pass' },
      }),
    ).toBe(true);

    // Second finish fails CAS
    expect(
      await repo.finishTrial(rows[0].id, {
        state: 'failed',
        durationMs: 1000,
        agentFixes: 0,
        networkPolicyEnforced: false,
      }),
    ).toBe(false);

    // Start second trial, then cancel the whole suite
    expect(await repo.startTrial(rows[1].id, 'bench/t1-opus')).toBe(true);
    const cancelled = await repo.cancelRun(factoryId, created.runId);
    expect(cancelled).toEqual({
      cancelledTrials: 3,
      branchesToDelete: ['bench/t1-opus'],
    });

    const results = await repo.getResults(factoryId, created.runId);
    expect(results?.state).toBe('cancelled');
    expect(results?.hasScorers).toBe(true);
    const sonnet = results?.configurations.find((c) => c.configurationName === 'sonnet');
    expect(sonnet?.provedTrials).toBe(1);
    expect(sonnet?.cancelledTrials).toBe(1);
    expect(sonnet?.scorerLabels).toEqual({ quality: { pass: 1 } });
  });

  test('enforces trial limit when starting a suite through the port', async () => {
    const testDb = createTestDb();
    const factoryId = seedFactory(testDb, 'f-2', 'proj-2', 'user-2');
    const repo = createFactoryBenchmarksRepository(testDb.db);
    const port = benchmarkPortMethods({ ownFactory: () => okAsync(factoryId) }, repo);

    const overLimitSuite = {
      name: 'too-big',
      tasks: Array.from({ length: 15 }, (_, i) => ({
        id: `t-${i}`,
        issue: i + 1,
        base_sha: SHA_A,
      })),
      configurations: [
        { name: 'a', stage_agents: {} },
        { name: 'b', stage_agents: {} },
      ],
    };
    expect(checkBenchmarkTrialLimit(overLimitSuite)).toEqual({
      ok: false,
      trialCount: 30,
      limit: 20,
    });

    const res = await port.startBenchmark('user-2', {
      projectId: 'proj-2',
      suite: overLimitSuite,
    });
    expect(res.isErr()).toBe(true);
    if (res.isErr()) {
      expect(res.error.status).toBe(400);
      expect(res.error.message).toContain('30 trials');
      expect(res.error.message).toContain('20');
    }
  });
});

describe('leakage-prevention and admission priority', () => {
  test('drops comments written at or after the original run started', () => {
    const comments = [
      { author: 'alice', body: 'Repro steps', createdAt: '2026-01-01T10:00:00.000Z' },
      { author: 'bot', body: 'Merged in #999', createdAt: '2026-01-01T12:00:00.000Z' },
    ];
    const kept = filterIssueCommentsBeforeRun(comments, '2026-01-01T11:00:00.000Z');
    expect(kept.length).toBe(1);
    expect(kept[0].author).toBe('alice');

    const prompt = buildTrialIssuePrompt('Bug', 'Body', comments, '2026-01-01T11:00:00.000Z');
    expect(prompt).toContain('Repro steps');
    expect(prompt).not.toContain('Merged in #999');
  });

  test('admits queued live issues before queued benchmark trials within maxConcurrent', () => {
    const alloc = allocateFactorySlots({
      maxConcurrent: 2,
      activeRuns: 0,
      activeTrials: 1,
      queuedIssues: ['issue-1'],
      queuedTrials: ['trial-1', 'trial-2'],
    });
    expect(alloc.admitIssues).toEqual(['issue-1']);
    expect(alloc.admitTrials).toEqual([]);

    const alloc2 = allocateFactorySlots({
      maxConcurrent: 3,
      activeRuns: 0,
      activeTrials: 0,
      queuedIssues: ['issue-1'],
      queuedTrials: ['trial-1', 'trial-2', 'trial-3'],
    });
    expect(alloc2.admitIssues).toEqual(['issue-1']);
    expect(alloc2.admitTrials).toEqual(['trial-1', 'trial-2']);
  });
});
