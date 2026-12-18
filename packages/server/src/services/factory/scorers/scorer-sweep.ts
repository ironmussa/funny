/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * One factory's scoring of live runs on a watcher tick (openspec
 * factory-outcomes-over-time, D7). At most one scoring thread per factory: a
 * claim whose thread runs is followed until it answers (also after a restart:
 * the thread id is on the claim); otherwise the next due run is sampled within
 * the daily limit, claimed, and its thread started. None starts while the
 * enabler's account is paused. A thread that cannot start or does not answer
 * is a failed score, never retried. A score never changes the run.
 */

import type {
  FactoryScoredOutcome,
  FactoryScoreRecord,
  FactoryScorerDefinition,
} from '@funny/shared/contracts/factory-scorers';
import type { Result } from 'neverthrow';
import type { z } from 'zod';

import type { RoleAgent, RolePoll, RoleRequest, RoleRunner } from '../role-runner/index.js';
import type { createFactoryScoresRepository } from './factory-scores-store.js';
import { gradeScorerAnswer } from './parse-scorer.js';
import { scorerOutputSchema, scorerRoleRequest } from './run-scorer-role.js';
import { planScorerSweep } from './sampling.js';
import { nextScoreDue, type ScorableRun } from './score-selection.js';

const MINUTE_MS = 60 * 1000;
/** A claim whose thread never got stored is given up after this. */
const START_TIMEOUT_MS = 10 * MINUTE_MS;
/** A scoring thread that has not answered after this is a failed score. */
const SCORER_TIMEOUT_MS = 2 * 60 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A run as the sweep reads it: what selection reads, and what the role is given. */
export interface SweepRun extends ScorableRun {
  issueNumber: number | null;
  failureReason: string | null;
  /** What the role reads as the diff: how to read the change, or `NO_PULL_REQUEST_DIFF`. */
  diff: string;
  verdicts: string;
}

/** A scorer from the repository, with the commit it was read at. */
export interface SweepScorer {
  scorer: FactoryScorerDefinition;
  commit: string | null;
}

export interface ScorerSweepDeps {
  factoryId: string;
  projectId: string;
  mode: RoleRequest['scope']['mode'];
  scores: Pick<
    ReturnType<typeof createFactoryScoresRepository>,
    | 'claim'
    | 'attachThread'
    | 'recordScore'
    | 'recordFailed'
    | 'recordNotSampled'
    | 'claimedOf'
    | 'countClaimedSince'
    | 'listForRuns'
  >;
  roles: Pick<RoleRunner, 'start' | 'poll' | 'release'>;
  /** The repository's valid scorers (none: nothing is scored). */
  scorers(): Promise<SweepScorer[]>;
  /** The factory's runs that ended in the scoring horizon. */
  endedRuns(): Promise<SweepRun[]>;
  agent(scorer: FactoryScorerDefinition): Promise<Result<RoleAgent, string>>;
  issueText(issueNumber: number): Promise<string>;
  /** Whether the enabler's account is paused by a usage limit. */
  paused: boolean;
  now?: () => number;
}

/** What one sweep did, for its log line and tests. */
export type ScorerSweepStep =
  | 'paused'
  | 'waiting'
  | 'scored'
  | 'failed'
  | 'nothing-due'
  | 'not-sampled'
  | 'started';

const keyOf = (claim: FactoryScoreRecord) => ({
  runId: claim.runId,
  scorerName: claim.scorerName,
  gradedState: claim.gradedState,
});

/** What a poll of the scoring thread says: its answer, a failure, or still waiting. */
function pollVerdict(
  poll: RolePoll<z.output<typeof scorerOutputSchema>>,
  scorer: FactoryScorerDefinition,
  age: number,
): { kind: 'waiting' } | { kind: 'fail'; reason: string } | { kind: 'graded'; graded: Graded } {
  if (poll.kind === 'running') {
    return age > SCORER_TIMEOUT_MS
      ? { kind: 'fail', reason: 'The scoring thread did not answer in time.' }
      : { kind: 'waiting' };
  }
  if (poll.kind === 'missing') return { kind: 'fail', reason: 'The scoring thread is missing.' };
  if (poll.kind === 'ended') {
    return { kind: 'fail', reason: `The scoring thread ended ${poll.status}.` };
  }
  if (poll.kind === 'no-answer') return { kind: 'fail', reason: poll.reason };
  const graded = gradeScorerAnswer(scorer, poll.value);
  return graded.ok ? { kind: 'graded', graded } : { kind: 'fail', reason: graded.reason };
}

type Graded = Extract<ReturnType<typeof gradeScorerAnswer>, { ok: true }>;

/** Follow the factory's claim in hand: its answer, its failure, or still waiting. */
async function follow(
  deps: ScorerSweepDeps,
  claim: FactoryScoreRecord,
  now: number,
): Promise<ScorerSweepStep> {
  const age = now - Date.parse(claim.createdAt);
  const threadId = claim.threadId;
  const fail = async (rationale: string) => {
    await deps.scores.recordFailed({ ...keyOf(claim), rationale, threadId });
    if (threadId) await deps.roles.release(threadId);
    return 'failed' as const;
  };
  if (!threadId) {
    return age > START_TIMEOUT_MS ? fail('The scoring thread did not start.') : 'waiting';
  }
  const scorer = (await deps.scorers()).find((one) => one.scorer.name === claim.scorerName);
  if (!scorer) return fail('The scorer is no longer in the repository.');
  const poll = await deps.roles.poll(threadId, {
    schema: scorerOutputSchema,
    reemit: true,
    who: `scorer "${claim.scorerName}"`,
  });
  const verdict = pollVerdict(poll, scorer.scorer, age);
  if (verdict.kind === 'waiting') return 'waiting';
  if (verdict.kind === 'fail') return fail(verdict.reason);
  await deps.scores.recordScore({ ...keyOf(claim), ...verdict.graded, threadId });
  await deps.roles.release(threadId);
  return 'scored';
}

/** The run outcome as the scoring role reads it. */
function outcomeText(gradedState: FactoryScoredOutcome, run: SweepRun): string {
  return run.failureReason ? `${gradedState}: ${run.failureReason}` : gradedState;
}

/** The next due score, with its run and the commit its scorer was read at; null when none. */
async function pickDue(deps: ScorerSweepDeps, now: number) {
  const scorers = await deps.scorers();
  if (scorers.length === 0) return null;
  const runs = await deps.endedRuns();
  const scores = await deps.scores.listForRuns(runs.map((run) => run.id));
  if (scores.isErr()) return null;
  const due = nextScoreDue({
    runs,
    scorers: scorers.map((one) => one.scorer),
    scores: scores.value,
    now,
  });
  if (!due) return null;
  return {
    ...due,
    run: runs.find((one) => one.id === due.run.id)!,
    commit: scorers.find((one) => one.scorer.name === due.scorer.name)?.commit ?? null,
  };
}

type Due = NonNullable<Awaited<ReturnType<typeof pickDue>>>;

/** Whether the due score is sampled within the factory's daily limit. */
async function sampled(deps: ScorerSweepDeps, due: Due, now: number): Promise<boolean> {
  const claimedToday = (
    await deps.scores.countClaimedSince(deps.factoryId, new Date(now - DAY_MS).toISOString())
  ).unwrapOr(Number.POSITIVE_INFINITY);
  const plan = planScorerSweep({
    runId: due.run.id,
    executedSteps: new Set(due.run.steps),
    scorers: [due.scorer],
    claimedToday,
  });
  return plan.toScore.length > 0;
}

/** Start the claimed score's thread and store its id; a failed start is a failed score. */
async function launch(
  deps: ScorerSweepDeps,
  due: Due,
  key: { runId: string; scorerName: string; gradedState: FactoryScoredOutcome },
): Promise<ScorerSweepStep> {
  const failed = async (rationale: string) => {
    await deps.scores.recordFailed({ ...key, rationale, threadId: null });
    return 'failed' as const;
  };
  const agent = await deps.agent(due.scorer);
  if (agent.isErr()) return failed(agent.error);
  const { run } = due;
  const started = await deps.roles.start(
    scorerRoleRequest({
      scorer: due.scorer,
      runId: run.id,
      issueNumber: run.issueNumber,
      projectId: deps.projectId,
      mode: deps.mode,
      agent: agent.value,
      issueText: run.issueNumber === null ? '' : await deps.issueText(run.issueNumber),
      diff: run.diff,
      verdicts: run.verdicts,
      outcome: outcomeText(due.gradedState, run),
    }),
  );
  if (started.isErr()) return failed(started.error);
  await deps.scores.attachThread(key, started.value);
  return 'started';
}

/** Sample, claim and start the next due score. */
async function startNext(deps: ScorerSweepDeps, now: number): Promise<ScorerSweepStep> {
  const due = await pickDue(deps, now);
  if (!due) return 'nothing-due';
  const key = { runId: due.run.id, scorerName: due.scorer.name, gradedState: due.gradedState };
  const row = { ...key, factoryId: deps.factoryId, scorerCommit: due.commit };
  if (!(await sampled(deps, due, now))) {
    // Not sampled, or the daily limit: recorded so the run is not picked again.
    await deps.scores.recordNotSampled(row);
    return 'not-sampled';
  }
  const claimed = await deps.scores.claim(row);
  if (claimed.isErr() || !claimed.value) return 'waiting';
  return launch(deps, due, key);
}

/** One tick of one factory's scoring. */
export async function sweepScores(deps: ScorerSweepDeps): Promise<ScorerSweepStep> {
  const now = (deps.now ?? Date.now)();
  const claimed = (await deps.scores.claimedOf(deps.factoryId)).unwrapOr([]);
  // One scoring thread per factory: the claim in hand is followed first, even while paused.
  if (claimed.length > 0) return follow(deps, claimed[0]!, now);
  if (deps.paused) return 'paused';
  return startNext(deps, now);
}
