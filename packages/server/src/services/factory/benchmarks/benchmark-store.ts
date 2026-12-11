/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Compare-and-set store for `factory_benchmark_runs` and
 * `factory_benchmark_trials` (openspec factory-definition-and-measurement, D7).
 *
 * Trial state machine: `queued → running → proved | failed | cancelled`
 * (also `queued → cancelled` when cancelled before starting).
 */

import { randomUUID } from 'node:crypto';

import {
  BENCHMARK_RUN_STATES,
  BENCHMARK_TRIAL_STATES,
  type BenchmarkRunState,
  type BenchmarkSuite,
  type BenchmarkTrialState,
  type FactoryBenchmarkRunResults,
  type FactoryBenchmarkTrialView,
} from '@funny/shared/contracts/factory-benchmarks';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import { db as defaultDb } from '../../../db/index.js';
import { factoryBenchmarkRuns, factoryBenchmarkTrials } from '../../../db/schema.js';
import { summarizeBenchmarkRun } from './results-summary.js';

export type BenchmarksDb = typeof defaultDb;

const scorerLabelsRecordSchema = z.record(z.string(), z.string());
const trialStateSchema = z.enum(BENCHMARK_TRIAL_STATES);
const runStateSchema = z.enum(BENCHMARK_RUN_STATES);

function rowToTrialView(
  row: typeof factoryBenchmarkTrials.$inferSelect,
): FactoryBenchmarkTrialView {
  const labelsParsed = row.scorerLabelsJson
    ? parseStoredJson(scorerLabelsRecordSchema, row.scorerLabelsJson, 'benchmark scorer labels')
    : null;
  const stateParsed = trialStateSchema.safeParse(row.state);
  return {
    id: row.id,
    benchmarkRunId: row.benchmarkRunId,
    taskId: row.taskId,
    issueNumber: row.issueNumber,
    baseSha: row.baseSha,
    configurationName: row.configurationName,
    state: stateParsed.success ? stateParsed.data : 'failed',
    branchName: row.branchName,
    durationMs: row.durationMs,
    agentFixes: row.agentFixes,
    networkPolicyEnforced: row.networkPolicyEnforced === 1,
    scorerLabels: labelsParsed?.ok ? labelsParsed.value : {},
    error: row.error,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  };
}

export interface FactoryBenchmarksRepository {
  createRun(input: {
    factoryId: string;
    startedByUserId: string;
    suite: BenchmarkSuite;
    suiteCommit?: string | null;
    nowIso?: string;
  }): Promise<FactoryBenchmarkRunResults>;

  /** CAS `queued -> running`. Returns false if the trial was already claimed or cancelled. */
  startTrial(trialId: string, branchName: string, nowIso?: string): Promise<boolean>;

  /** CAS `running -> proved | failed`. Returns false if already terminal. */
  finishTrial(
    trialId: string,
    outcome: {
      state: 'proved' | 'failed';
      durationMs: number;
      agentFixes: number;
      networkPolicyEnforced: boolean;
      scorerLabels?: Record<string, string>;
      error?: string | null;
    },
    nowIso?: string,
  ): Promise<boolean>;

  /** Cancel a benchmark run and all non-terminal trials atomically. */
  cancelRun(
    factoryId: string,
    benchmarkRunId: string,
    nowIso?: string,
  ): Promise<{ cancelledTrials: number; branchesToDelete: string[] } | null>;

  getResults(factoryId: string, benchmarkRunId: string): Promise<FactoryBenchmarkRunResults | null>;

  listRuns(factoryId: string): Promise<FactoryBenchmarkRunResults[]>;
}

export function createFactoryBenchmarksRepository(
  db: BenchmarksDb = defaultDb,
): FactoryBenchmarksRepository {
  async function findRun(factoryId: string, benchmarkRunId: string) {
    const [run] = await db
      .select()
      .from(factoryBenchmarkRuns)
      .where(
        and(
          eq(factoryBenchmarkRuns.id, benchmarkRunId),
          eq(factoryBenchmarkRuns.factoryId, factoryId),
        ),
      );
    return run ?? null;
  }

  async function loadResults(
    factoryId: string,
    benchmarkRunId: string,
  ): Promise<FactoryBenchmarkRunResults | null> {
    const run = await findRun(factoryId, benchmarkRunId);
    if (!run) return null;
    const rows = await db
      .select()
      .from(factoryBenchmarkTrials)
      .where(eq(factoryBenchmarkTrials.benchmarkRunId, benchmarkRunId));
    const parsedState = runStateSchema.safeParse(run.state);
    const state: BenchmarkRunState = parsedState.success ? parsedState.data : 'running';
    return summarizeBenchmarkRun(
      {
        id: run.id,
        suiteName: run.suiteName,
        suiteCommit: run.suiteCommit,
        state,
        createdAt: run.createdAt,
        endedAt: run.endedAt,
      },
      rows.map(rowToTrialView),
    );
  }

  return {
    async createRun(input) {
      const nowIso = input.nowIso ?? new Date().toISOString();
      const runId = randomUUID();
      await db.insert(factoryBenchmarkRuns).values({
        id: runId,
        factoryId: input.factoryId,
        suiteName: input.suite.name,
        suiteCommit: input.suiteCommit ?? null,
        state: 'running',
        startedByUserId: input.startedByUserId,
        createdAt: nowIso,
        endedAt: null,
      });

      const trialRows = input.suite.tasks.flatMap((task) =>
        input.suite.configurations.map((cfg) => ({
          id: randomUUID(),
          benchmarkRunId: runId,
          factoryId: input.factoryId,
          taskId: task.id,
          issueNumber: task.issue,
          baseSha: task.base_sha,
          configurationName: cfg.name,
          stageAgentsJson: JSON.stringify(cfg.stage_agents),
          state: 'queued' satisfies BenchmarkTrialState,
          branchName: null,
          durationMs: null,
          agentFixes: 0,
          networkPolicyEnforced: 0,
          scorerLabelsJson: null,
          error: null,
          createdAt: nowIso,
          startedAt: null,
          endedAt: null,
        })),
      );
      if (trialRows.length > 0) {
        await db.insert(factoryBenchmarkTrials).values(trialRows);
      }

      return summarizeBenchmarkRun(
        {
          id: runId,
          suiteName: input.suite.name,
          suiteCommit: input.suiteCommit ?? null,
          state: 'running',
          createdAt: nowIso,
          endedAt: null,
        },
        trialRows.map(rowToTrialView),
      );
    },

    async startTrial(trialId, branchName, nowIso = new Date().toISOString()) {
      const updated = await db
        .update(factoryBenchmarkTrials)
        .set({ state: 'running', branchName, startedAt: nowIso })
        .where(
          and(eq(factoryBenchmarkTrials.id, trialId), eq(factoryBenchmarkTrials.state, 'queued')),
        )
        .returning({ id: factoryBenchmarkTrials.id });
      return updated.length > 0;
    },

    async finishTrial(trialId, outcome, nowIso = new Date().toISOString()) {
      const updated = await db
        .update(factoryBenchmarkTrials)
        .set({
          state: outcome.state,
          durationMs: outcome.durationMs,
          agentFixes: outcome.agentFixes,
          networkPolicyEnforced: outcome.networkPolicyEnforced ? 1 : 0,
          scorerLabelsJson: outcome.scorerLabels ? JSON.stringify(outcome.scorerLabels) : null,
          error: outcome.error ?? null,
          endedAt: nowIso,
        })
        .where(
          and(eq(factoryBenchmarkTrials.id, trialId), eq(factoryBenchmarkTrials.state, 'running')),
        )
        .returning({ benchmarkRunId: factoryBenchmarkTrials.benchmarkRunId });

      if (updated.length === 0) return false;
      const runId = updated[0].benchmarkRunId;
      const remaining = await db
        .select({ id: factoryBenchmarkTrials.id })
        .from(factoryBenchmarkTrials)
        .where(
          and(
            eq(factoryBenchmarkTrials.benchmarkRunId, runId),
            inArray(factoryBenchmarkTrials.state, ['queued', 'running']),
          ),
        );
      if (remaining.length === 0) {
        await db
          .update(factoryBenchmarkRuns)
          .set({ state: 'completed', endedAt: nowIso })
          .where(
            and(eq(factoryBenchmarkRuns.id, runId), eq(factoryBenchmarkRuns.state, 'running')),
          );
      }
      return true;
    },

    async cancelRun(factoryId, benchmarkRunId, nowIso = new Date().toISOString()) {
      const run = await findRun(factoryId, benchmarkRunId);
      if (!run) return null;

      await db
        .update(factoryBenchmarkRuns)
        .set({ state: 'cancelled', endedAt: nowIso })
        .where(eq(factoryBenchmarkRuns.id, benchmarkRunId));

      const cancelled = await db
        .update(factoryBenchmarkTrials)
        .set({ state: 'cancelled', endedAt: nowIso })
        .where(
          and(
            eq(factoryBenchmarkTrials.benchmarkRunId, benchmarkRunId),
            inArray(factoryBenchmarkTrials.state, ['queued', 'running']),
          ),
        )
        .returning({ branchName: factoryBenchmarkTrials.branchName });

      const branchesToDelete = cancelled
        .map((c) => c.branchName)
        .filter((b): b is string => Boolean(b));
      return { cancelledTrials: cancelled.length, branchesToDelete };
    },

    getResults: loadResults,

    async listRuns(factoryId) {
      const runs = await db
        .select({ id: factoryBenchmarkRuns.id })
        .from(factoryBenchmarkRuns)
        .where(eq(factoryBenchmarkRuns.factoryId, factoryId))
        .orderBy(desc(factoryBenchmarkRuns.createdAt))
        .limit(25);
      const results: FactoryBenchmarkRunResults[] = [];
      for (const r of runs) {
        const res = await loadResults(factoryId, r.id);
        if (res) results.push(res);
      }
      return results;
    },
  };
}
