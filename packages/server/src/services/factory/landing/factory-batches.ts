/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * Batches of the issue factory's merge queue (openspec factory-integration,
 * D2-D3). A state machine with compare-and-set writers:
 *
 *   building ──▶ testing ──▶ merging ──▶ merged | partial
 *      ▲            │  ▲          │
 *      │            ▼  │          └──▶ failed
 *      ├──────── retesting ──▶ bisecting ──▶ split
 *      └── (rebuild: base moved, a member left; attempt + 1)
 *
 * - `building`: the leader merges the members onto the staging branch.
 * - `testing`: CI tests the finished batch on the queue branch.
 * - `retesting`: it was red; the same tree is tested once more (a flake?).
 * - `bisecting`: still red; halves are tested apart (`factory_batch_attempts`).
 * - `merging`: green on its base; the members' pull requests merge in order.
 * - Ends: `merged` (every member landed), `partial` (a merge was refused
 *   after earlier members landed), `split` (bisection sent culprits back and
 *   requeued the rest), `abandoned` (the leader stopped, or CI never ran on
 *   the queue branch), `failed` (the host could not be used).
 *
 * At most one batch that has not ended exists per repository and base branch
 * (the partial unique index of migration 114): starting one is an insert the
 * index refuses while another is active.
 */

import type { FailingCheck } from '@funny/core/github-app';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';

export const BATCH_STATES = [
  'building',
  'testing',
  'retesting',
  'bisecting',
  'merging',
  'merged',
  'partial',
  'split',
  'abandoned',
  'failed',
] as const;
export type FactoryBatchState = (typeof BATCH_STATES)[number];

/** The states a batch ends in: its row keeps them, with `ended_at`. */
export const ENDED: ReadonlySet<FactoryBatchState> = new Set([
  'merged',
  'partial',
  'split',
  'abandoned',
  'failed',
]);

const ACTIVE = ['building', 'testing', 'retesting', 'bisecting', 'merging'] as const;

/** Each transition and the states it may start from. */
export const BATCH_TRANSITIONS = {
  test: { from: ['building'], to: 'testing' },
  retest: { from: ['testing'], to: 'retesting' },
  bisect: { from: ['testing', 'retesting'], to: 'bisecting' },
  merge: { from: ['testing', 'retesting'], to: 'merging' },
  merged: { from: ['merging'], to: 'merged' },
  partial: { from: ['merging'], to: 'partial' },
  split: { from: ['bisecting'], to: 'split' },
  abandon: { from: [...ACTIVE], to: 'abandoned' },
  fail: { from: [...ACTIVE], to: 'failed' },
} as const satisfies Record<string, { from: readonly FactoryBatchState[]; to: FactoryBatchState }>;

export type FactoryBatchTransition = keyof typeof BATCH_TRANSITIONS;

/** One pull request in a batch: whose run it is, and the head commit the batch tests. */
export const batchMemberSchema = z.object({
  runId: z.string(),
  factoryId: z.string(),
  /** The run's enabler: every write about this member uses their capped token. */
  userId: z.string(),
  projectId: z.string(),
  prNumber: z.number().int().positive(),
  headSha: z.string(),
});
export type FactoryBatchMember = z.infer<typeof batchMemberSchema>;

/** How a batch ended, for the runs and the metrics. */
export const batchResultSchema = z.object({
  /** One line a person can read. */
  summary: z.string(),
  /** Members that landed, in order, with the commit each merge made. */
  landed: z.array(z.object({ runId: z.string(), sha: z.string() })).default([]),
  /** Members isolated as the cause of a red batch. */
  culprits: z.array(z.string()).default([]),
  /** Members sent back to the queue to be tested again. */
  requeued: z.array(z.string()).default([]),
  /** A red that turned green on the same tree. */
  flake: z.boolean().default(false),
  /** A merge was refused after earlier members landed (D3): the base holds an untested prefix. */
  partialLanding: z.boolean().default(false),
});
export type FactoryBatchResult = z.infer<typeof batchResultSchema>;

export interface FactoryBatch {
  id: string;
  repo: string;
  baseBranch: string;
  state: FactoryBatchState;
  attempt: number;
  leaderRunId: string;
  members: FactoryBatchMember[];
  baseSha: string | null;
  stagingBranch: string;
  queueBranch: string;
  queueSha: string | null;
  result: FactoryBatchResult | null;
  createdAt: string;
  endedAt: string | null;
}

export type FactoryBatchAttemptState = 'testing' | 'green' | 'red' | 'abandoned';

export interface FactoryBatchAttempt {
  id: string;
  batchId: string;
  /** The run ids of the members it tests. */
  members: string[];
  branch: string;
  sha: string | null;
  state: FactoryBatchAttemptState;
  createdAt: string;
}

export type FactoryBatchesError = { kind: 'storage'; message: string };

export interface StartBatchInput {
  repo: string;
  baseBranch: string;
  leaderRunId: string;
  members: FactoryBatchMember[];
}

/** What a transition may write besides the state. */
export interface BatchChanges {
  members?: FactoryBatchMember[];
  baseSha?: string;
  queueSha?: string;
  result?: FactoryBatchResult;
}

/**
 * The store of batches and their bisection attempts. The queue works against
 * this contract; the server's implementation is `store/factory-batches-store.ts`.
 */
export interface FactoryBatchesRepository {
  /** Start a batch for the repository's base branch; null when another one has not ended. */
  start(input: StartBatchInput): ResultAsync<FactoryBatch | null, FactoryBatchesError>;
  /** Move a batch along `transition`, only from its legal states; whether it moved. */
  move(
    id: string,
    transition: FactoryBatchTransition,
    changes?: BatchChanges,
  ): ResultAsync<boolean, FactoryBatchesError>;
  /** Build the batch again with `members`, as its next attempt; whether it moved. */
  rebuild(id: string, members: FactoryBatchMember[]): ResultAsync<boolean, FactoryBatchesError>;
  get(id: string): ResultAsync<FactoryBatch | null, FactoryBatchesError>;
  /** The batch that has not ended on the repository's base branch, if any. */
  active(repo: string, baseBranch: string): ResultAsync<FactoryBatch | null, FactoryBatchesError>;
  /** Test `members` (run ids) of a red batch apart, on `branch`. */
  addAttempt(
    batchId: string,
    members: string[],
    branch: string,
  ): ResultAsync<FactoryBatchAttempt, FactoryBatchesError>;
  /** Record the commit an attempt tests, while it is testing. */
  attemptSha(id: string, sha: string): ResultAsync<boolean, FactoryBatchesError>;
  /** End an attempt that is testing, with the checks a red one broke; whether it was. */
  endAttempt(
    id: string,
    state: Exclude<FactoryBatchAttemptState, 'testing'>,
    result?: FailingCheck[],
  ): ResultAsync<boolean, FactoryBatchesError>;
  attemptsOf(batchId: string): ResultAsync<FactoryBatchAttempt[], FactoryBatchesError>;
  /** Whether run `runId` was isolated as the cause of a red batch at commit `sha`. */
  culpritAt(repo: string, runId: string, sha: string): ResultAsync<boolean, FactoryBatchesError>;
  /** How long CI took on the repository's queue branches, for the last `limit` batches. */
  ciDurations(repo: string, limit?: number): ResultAsync<number[], FactoryBatchesError>;
}
