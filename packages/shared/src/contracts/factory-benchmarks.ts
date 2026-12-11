/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: contract
 * @domain layer: shared
 *
 * Contracts and schema for `.funny/benchmarks/<suite>/suite.yaml`,
 * trial state machine, and comparative benchmark results
 * (openspec factory-definition-and-measurement, D7).
 */

import { z } from 'zod';

import { factoryEffortLevelSchema } from './factory-stage-agents.js';

export const DEFAULT_BENCHMARK_MAX_TRIALS = 20;
export const LOW_SAMPLE_TRIAL_THRESHOLD = 5;

const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

const benchmarkStageAgentSchema = z
  .object({
    provider: z.string().trim().min(1).max(32),
    model: z.string().trim().min(1).max(64),
    effort: factoryEffortLevelSchema.optional(),
  })
  .strict();

export const benchmarkTaskSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    issue: z.number().int().positive(),
    base_sha: z
      .string()
      .trim()
      .regex(FULL_SHA_RE, 'base_sha must be a full 40-character commit SHA'),
  })
  .strict();

export type BenchmarkTask = z.infer<typeof benchmarkTaskSchema>;

export const benchmarkConfigurationSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    stage_agents: z.record(z.string().min(1).max(64), benchmarkStageAgentSchema),
  })
  .strict();

export type BenchmarkConfiguration = z.infer<typeof benchmarkConfigurationSchema>;

export const benchmarkSuiteSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    tasks: z.array(benchmarkTaskSchema).min(1).max(100),
    configurations: z.array(benchmarkConfigurationSchema).min(1).max(20),
    max_trials: z.number().int().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((suite, ctx) => {
    const taskIds = new Set<string>();
    for (let i = 0; i < suite.tasks.length; i++) {
      const id = suite.tasks[i].id;
      if (taskIds.has(id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tasks', i, 'id'],
          message: `Duplicate task id "${id}"`,
        });
      }
      taskIds.add(id);
    }
    const configNames = new Set<string>();
    for (let i = 0; i < suite.configurations.length; i++) {
      const name = suite.configurations[i].name;
      if (configNames.has(name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['configurations', i, 'name'],
          message: `Duplicate configuration name "${name}"`,
        });
      }
      configNames.add(name);
    }
  });

export type BenchmarkSuite = z.infer<typeof benchmarkSuiteSchema>;

export const BENCHMARK_TRIAL_STATES = [
  'queued',
  'running',
  'proved',
  'failed',
  'cancelled',
] as const;

export type BenchmarkTrialState = (typeof BENCHMARK_TRIAL_STATES)[number];

export const BENCHMARK_RUN_STATES = ['running', 'completed', 'cancelled'] as const;

export type BenchmarkRunState = (typeof BENCHMARK_RUN_STATES)[number];

export interface FactoryBenchmarkTrialView {
  id: string;
  benchmarkRunId: string;
  taskId: string;
  issueNumber: number;
  baseSha: string;
  configurationName: string;
  state: BenchmarkTrialState;
  branchName: string | null;
  durationMs: number | null;
  agentFixes: number;
  networkPolicyEnforced: boolean;
  scorerLabels: Record<string, string>;
  error: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface FactoryBenchmarkConfigSummary {
  configurationName: string;
  totalTrials: number;
  provedTrials: number;
  failedTrials: number;
  cancelledTrials: number;
  medianDurationMs: number | null;
  meanAgentFixes: number | null;
  networkOpenCount: number;
  /** Per-scorer label counts (e.g. `{ quality: { pass: 3, fail: 1 } }`). Empty when no scorers ran. */
  scorerLabels: Record<string, Record<string, number>>;
}

export interface FactoryBenchmarkTaskRow {
  taskId: string;
  issueNumber: number;
  baseSha: string;
  outcomes: Record<
    string,
    {
      state: BenchmarkTrialState;
      durationMs: number | null;
      agentFixes: number;
      networkPolicyEnforced: boolean;
      scorerLabels: Record<string, string>;
    }
  >;
}

export interface FactoryBenchmarkRunResults {
  runId: string;
  suiteName: string;
  suiteCommit: string | null;
  state: BenchmarkRunState;
  totalTrials: number;
  lowSampleNote: boolean;
  hasScorers: boolean;
  createdAt: string;
  endedAt: string | null;
  configurations: FactoryBenchmarkConfigSummary[];
  tasks: FactoryBenchmarkTaskRow[];
}

export const startBenchmarkSuiteInput = z
  .object({
    projectId: z.string().min(1),
    suite: benchmarkSuiteSchema,
    suiteCommit: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type StartBenchmarkSuiteInput = z.infer<typeof startBenchmarkSuiteInput>;

export const cancelBenchmarkRunInput = z
  .object({
    projectId: z.string().min(1),
    benchmarkRunId: z.string().min(1),
  })
  .strict();

export type CancelBenchmarkRunInput = z.infer<typeof cancelBenchmarkRunInput>;

export const benchmarkResultsInput = z
  .object({
    projectId: z.string().min(1),
    benchmarkRunId: z.string().min(1),
  })
  .strict();

export type BenchmarkResultsInput = z.infer<typeof benchmarkResultsInput>;
