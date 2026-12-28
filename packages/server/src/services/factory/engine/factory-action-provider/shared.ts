/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: model
 * @domain layer: application
 *
 * The types, constants and pure helpers of the factory's `ActionProvider`
 * (`../factory-action-provider.ts`), shared by the modules it is split into.
 */

import {
  FACTORY_RUN_REASON_TEXT,
  REVIEW_FAILED_HOLD,
  type FactoryChangeKind,
  type FactoryRisk,
  type FactoryRunMetrics,
} from '@funny/shared/contracts/factory';
import type { FactoryStageEnvironment } from '@funny/shared/contracts/factory-definition';
import type { ActionResult, MemberRequest, SpawnAgentOpts } from '@funny/workflows/compiler';
import { okAsync, type Result, type ResultAsync } from 'neverthrow';
import { z } from 'zod';

import type { ThreadOutcome, WaitAfter } from '../../../thread-waits/thread-waits.js';
import type { ResolvedStepOptions } from '../../flow/index.js';
import type {
  FactoryPullRequestRef,
  FactoryPullRequests,
  HostAccessError,
} from '../../host/index.js';
import { proofAllowsMerge } from '../../proof/index.js';
import {
  HIGH_RISK_HOLD,
  type FactoryRunScope,
  type GateDecision,
  type FactoryThreadMode,
  type RegressionProofRecord,
} from '../../runs/index.js';
import type { TestWeakeningFinding } from '../../test-guard/index.js';
import type { KeptWorktree } from '../factory-thread-requests.js';

/**
 * A proof the agent can fix (its test): the flows retry it with the agent.
 * Matched by `should_retry: "$contains(error, 'Regression proof failed')"`.
 */
export const proofFailed = (why: string): ActionResult => ({
  ok: false,
  error: `Regression proof failed: ${why}`,
});

/** A proof that could not run or decide (runner, setup, time): no agent fix is tried. */
export const proofUnavailable = (why: string): ActionResult => ({
  ok: false,
  error: `Regression proof unavailable: ${why}`,
});

/** What a "no change" comment says about a checkout that was kept. */
export function keptWorktreeLine(kept: KeptWorktree): string {
  const parts = [
    kept.dirtyFileCount > 0 ? `${kept.dirtyFileCount} uncommitted file(s)` : null,
    kept.unpushedCommitCount > 0 ? `${kept.unpushedCommitCount} unpushed commit(s)` : null,
  ].filter(Boolean);
  const what = parts.length > 0 ? parts.join(' and ') : 'work that could not be checked';
  return `The run's checkout was kept because it holds ${what}: \`${kept.worktreePath}\`.`;
}

/**
 * Why `merge` left a run for a person instead of merging (change
 * factory-agent-roles, D8). The run row shows the reason.
 */
export const MERGE_HOLD_REASONS = {
  /** The branch no longer contains the commit that was reviewed before (a force push). */
  rewritten: FACTORY_RUN_REASON_TEXT['history-rewritten'],
  /** The head commit has no verdict of the flow's `review` step. */
  noReview: FACTORY_RUN_REASON_TEXT['no-review'],
  /** Its verdict does not allow a merge. */
  reviewFailed: REVIEW_FAILED_HOLD,
  /** The change is high risk and the factory merges only low-risk changes; a member may approve it. */
  highRisk: HIGH_RISK_HOLD,
  /** Its merge rounds that reached the implementing agent are spent. */
  mergeRounds: FACTORY_RUN_REASON_TEXT['merge-rounds-spent'],
  /** A stacked run whose blocker has not landed, or whose pull request could not be retargeted. */
  stacked: FACTORY_RUN_REASON_TEXT.stacked,
  /**
   * The merge queue found it may not merge the commit its batch tested, or could not test it:
   * the event and the gate record. The run stores the queue's own sentence (`heldFailureReason`).
   */
  queue: FACTORY_RUN_REASON_TEXT['merge-queue'],
  /** GitHub refused the merge each time because a branch had just moved. */
  baseMoving: FACTORY_RUN_REASON_TEXT['base-moving'],
  /** The pull request has comments the factory has not acted on yet (openspec factory-pr-comments). */
  prComments: FACTORY_RUN_REASON_TEXT['pr-comments'],
} as const;

/**
 * Merges GitHub may refuse in one visit to `merge` because the base or the
 * head moved, before the run waits for a person (openspec
 * factory-merge-fewer-bounces, D1). Each one costs a round of checks.
 */
export const MAX_STALE_MERGES = 3;

/** Merge rounds that may reach the implementing agent before the run waits for a person. */
export const MAX_MERGE_ROUNDS_TO_AGENT = 2;

/**
 * Why a run without a commit or a pull request waits for a person: its checkout
 * held unsaved work, so the agent may not have meant "nothing to change".
 */
export const NO_CHANGE_REASON = FACTORY_RUN_REASON_TEXT['no-change'];

/**
 * Why a run whose agent committed but never pushed waits for a person: its
 * checkout holds unpushed commits (kept), so the work is done but not on
 * GitHub. Said apart from `no change`, which has nothing committed (#542).
 */
export const NOT_PUSHED_REASON = FACTORY_RUN_REASON_TEXT['not-pushed'];

/**
 * The reason a run waits with when its checkouts were kept: `not pushed` when
 * they hold commits and nothing uncommitted, else `no change` (unsaved files
 * are the work a person must not lose).
 */
export function keptWorkReason(kept: readonly KeptWorktree[]): string {
  const committed = kept.some((one) => one.unpushedCommitCount > 0);
  const unsaved = kept.some((one) => one.dirtyFileCount > 0);
  return committed && !unsaved ? NOT_PUSHED_REASON : NO_CHANGE_REASON;
}

/** The label an issue gets when its run ended with no change: a person decides what is next. */
export const NO_CHANGE_TRIAGE_LABEL = 'needs-triage';

/** The fixed first line of the issue comment a "no change" run posts. */
export const NO_CHANGE_LINE = 'The issue factory made no change for this issue. The agent said:';

export type { FactoryRunScope, FactoryThreadMode, IssueRunScope } from '../../runs/index.js';
/**
 * Who reads the repository for a run, and with which base branch: every read
 * of "the base" for a run goes through this reader, so the run's recorded
 * branch is what `defaultBranch()` answers.
 */
export const runReaderOf = (
  scope: Pick<FactoryRunScope, 'repo' | 'userId' | 'projectId' | 'baseBranch'>,
) => ({
  repo: scope.repo,
  ownerId: scope.userId,
  projectId: scope.projectId,
  baseBranch: scope.baseBranch ?? null,
});

/** What one agent step ran with, as the run records it. */
export interface StepOptionsEntry extends ResolvedStepOptions {
  threadId: string;
}

/**
 * The agent options a launch or follow-up body carries (unset fields are
 * omitted). A type alias, not an interface, so it fits a creation payload.
 */
export type StepAgentBody = {
  provider: string;
  model: string;
  permissionMode: string;
  effort?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
};

/** The body fields of a step's resolved options: every kept field explicit, the rest only when set. */
export function stepAgentBody(options: ResolvedStepOptions): StepAgentBody {
  const body: StepAgentBody = {
    provider: options.provider,
    model: options.model,
    permissionMode: options.permissionMode,
  };
  if (options.effort) body.effort = options.effort;
  if (options.allowedTools) body.allowedTools = options.allowedTools;
  if (options.disallowedTools) body.disallowedTools = options.disallowedTools;
  return body;
}

/** Following up on a run's thread, as the enabler. */
export interface FactoryContinuation {
  /**
   * Send `content` with the step's agent options (provider, model, permission
   * mode, …). `environment` is what the step's stage allows it from now on;
   * absent: the thread keeps what it has.
   */
  followUp(
    threadId: string,
    content: string,
    options?: StepAgentBody,
    environment?: FactoryStageEnvironment,
  ): Promise<Result<void, string>>;
  /** The thread's `completedAt` now (before a follow-up runs it again). */
  completedAt(threadId: string): Promise<string | null>;
  /** Whether a member/user message reached the thread since `since` (an interrupted follow-up). */
  followedUpSince(threadId: string, since: string): Promise<boolean>;
  /**
   * Follow up on a thread that is not on the run's branch (a reviewer's):
   * `followUp` without the branch guard. Absent: such a thread cannot be asked again.
   */
  followUpOffBranch?(threadId: string, content: string): Promise<Result<void, string>>;
}

/**
 * What the factory starts a thread with: the fields of the runner's
 * thread-creation request (`createThreadSchema`) it sets. In `sandbox` mode
 * the watcher sends it to the sandbox thread launcher instead (`launchFor`).
 * A type alias, not an interface, so it stays a creation payload.
 */
export type FactoryLaunchBody = {
  projectId: string;
  title: string;
  mode: FactoryThreadMode;
  source: 'factory';
  prompt: string;
  baseBranch?: string;
  /** Start the worktree from `origin/<baseBranch>`. */
  baseFromRemote?: boolean;
  /** The worktree's branch: the run's, so the thread and its pull request share it. */
  branch?: string;
  /** Refuse the launch (409) when another worktree holds `branch`, never use another one. */
  requireBranch?: boolean;
  /** A failed worktree setup fails the thread instead of starting its agent. */
  requireSetup?: boolean;
  /** Prepare the worktree and wait idle; the prompt is sent later as the first message. */
  holdAgent?: boolean;
  /** The agent may only read (`threads.read_only`). */
  readOnly?: boolean;
  /** The secrets and hosts its stage allows it (`threads.stage_environment`). */
  stageEnvironment?: FactoryStageEnvironment;
  /** What a read-only agent reads besides its checkout (the issue's text). */
  roleInputs?: Record<string, string>;
  provider?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
};

/**
 * The metadata of a `merge` that sent the change back: why, what the agent
 * reads, and the node that regenerates it (when one does).
 */
export type SentBackMetadata = {
  outcome: 'sent_back';
  why: 'conflict' | 'checks';
  feedback: string;
  regenerate?: string;
};

/** The thread an agent step waits on; `after` when a follow-up runs it again. */
export interface StepThread {
  threadId: string;
  after?: WaitAfter;
  /** A step recorded before a resume, retry or take-over. */
  replayed?: boolean;
}

/**
 * What an agent step records in the journal about its work in progress, so
 * a resumed execution adopts it instead of starting it again.
 */
export const STEP_CHECKPOINT = z.discriminatedUnion('phase', [
  /** A launch was being made since `since`; its thread may exist. */
  z.object({ phase: z.literal('launching'), since: z.string() }),
  /**
   * The run's held implement thread, its worktree being prepared before the
   * run takes a slot (openspec worktree-setup-queue, D9).
   */
  z.object({ phase: z.literal('preparing'), threadId: z.string() }),
  /** A follow-up was being sent to `threadId` since `since`. */
  z.object({
    phase: z.literal('following-up'),
    threadId: z.string(),
    since: z.string(),
    before: z.string().nullable(),
  }),
  /** The step's thread, and what its wait waits for when a follow-up runs it again. */
  z.object({
    phase: z.literal('thread'),
    threadId: z.string(),
    after: z.object({ completedAt: z.string().nullable(), sentAt: z.string() }).optional(),
  }),
]);
export type StepCheckpoint = z.infer<typeof STEP_CHECKPOINT>;

/** Record a checkpoint of the step in progress (a no-op outside a journaled run). */
export type Checkpoint = (state: StepCheckpoint) => Promise<void>;

export const noCheckpoint: Checkpoint = async () => {};

/** Allowance for the runner's clock when comparing its timestamps with the server's. */
export const CLOCK_SLACK_MS = 60 * 1000;

/** How many changed paths a risk record keeps (the merge queue compares them, D11). */
export const MAX_RECORDED_PATHS = 300;

/** A factory step's timeout when the flow sets none: 10 minutes. */
export const DEFAULT_STEP_TIMEOUT_MS = 10 * 60_000;

export const refused = (step: string, why: string): ActionResult => ({
  ok: false,
  error: `${step} is not available in a factory flow: ${why}`,
});

/**
 * What every implementing step's agent is told about findings (openspec
 * project-orchestrator-tools, D8): fixed here, never in each flow.
 */
export const FINDINGS_INSTRUCTION =
  'If you notice something outside this task that needs work (a bug elsewhere, a flaky ' +
  'test, debt, a follow-up the task did not ask for), report it with the ' +
  'funny_factory_report_finding tool instead of fixing it, then keep working on this task. ' +
  'A finding changes nothing about this run: a person or an orchestrator decides whether ' +
  'it becomes an issue.';

/** The first prompt of an implementing step's thread: the step's, then the findings instruction. */
export const firstPrompted = (opts: SpawnAgentOpts): string =>
  `${prompted(opts)}\n\n${FINDINGS_INSTRUCTION}`;

export function prompted(opts: SpawnAgentOpts): string {
  const withContext = opts.context
    ? `${opts.prompt}\n\nContext from previous step:\n${opts.context}`
    : opts.prompt;
  return withMemberRequests(withContext, opts.memberRequests ?? []);
}

/**
 * A step that handles a rejected gate gets the member's comment as their
 * restated request (openspec factory-definition-and-measurement, D4). A gate
 * is answered only from a member's browser session, so the text is the
 * member's own, never an issue's or a comment's on GitHub.
 */
function withMemberRequests(prompt: string, requests: readonly MemberRequest[]): string {
  if (requests.length === 0) return prompt;
  const sections = requests.map(
    (request) =>
      `A member of the project rejected the gate \`${request.gateId}\` and asked for this:\n${request.text}`,
  );
  return `${prompt}\n\n${sections.join('\n\n')}`;
}

/** The verdicts `wait_ci` reports in its result metadata (`factory-ci-actions.ts`). */
const CI_VERDICT = z.enum(['green', 'no-checks', 'red', 'conflict', 'blocked', 'timeout']);

/** The counter a `wait_ci` verdict adds to, besides the round itself; null for a pass. */
const VERDICT_COUNTERS = {
  green: null,
  'no-checks': null,
  red: 'ciRed',
  conflict: 'conflicts',
  blocked: 'ciBlocked',
  timeout: 'ciTimeouts',
} satisfies Record<z.infer<typeof CI_VERDICT>, keyof FactoryRunMetrics | null>;

/** What the server found in one commit of the run's pull request. */
export interface ClassifiedHead {
  sha: string;
  findings: TestWeakeningFinding[];
  risk: FactoryRisk;
}

/** A proof the merge gate holds: its record, and what publishing it needs. */
export interface HeldProof {
  record: RegressionProofRecord;
  /** Whether this issue needs a regression test (decides the check's conclusion). */
  testRequired: boolean;
  /** Its verdict allows a merge. */
  ok: boolean;
  /** Its check is on GitHub. */
  checkPublished: boolean;
}

/** A proof that failed with a finding the agent can fix, and what it was asked for. */
export interface FailedProof {
  record: RegressionProofRecord;
  /** The verdict, as the step's error says it. */
  why: string;
  testRequired: boolean;
  /** The kind of change the run was taken as. */
  claimed: FactoryChangeKind;
  /** The agent turns (`agentTurns.count`) there were when it failed. */
  turn: number;
}

/** A stored proof that names its commit and whose verdict allows a merge; null otherwise. */
export function heldProofRecord(
  record: RegressionProofRecord | null | undefined,
  testRequired: boolean,
): RegressionProofRecord | null {
  return record?.headSha && proofAllowsMerge(record, testRequired) ? record : null;
}

export const PROOF_NOT_CONFIGURED: ActionResult = {
  ok: false,
  error:
    'Regression proof not configured: the flow has no regression_proof rules, so the factory does not merge.',
};

/** The counters after a reviewer event: a verdict counts as a review, a failing one also as a fail. */
export function reviewCounted(metrics: FactoryRunMetrics, event: string): FactoryRunMetrics {
  if (event === 'review_pass') return { ...metrics, reviews: metrics.reviews + 1 };
  if (event === 'review_fail') {
    return { ...metrics, reviews: metrics.reviews + 1, reviewFails: metrics.reviewFails + 1 };
  }
  return metrics;
}

/**
 * The counters after one `wait_ci` result. A stop or a GitHub access error is
 * not a CI round (no verdict about the code), so it counts nothing.
 */
export function countCiResult(
  metrics: FactoryRunMetrics,
  result: ActionResult,
): FactoryRunMetrics | null {
  const verdict = CI_VERDICT.safeParse(result.metadata?.verdict);
  if (!verdict.success) return null;
  const next = { ...metrics, ciRounds: metrics.ciRounds + 1 };
  const counter = VERDICT_COUNTERS[verdict.data];
  if (counter) next[counter] += 1;
  return next;
}

/** The risk gate's decision on the commit to merge (openspec factory-gate-outcomes): high is held for a member. */
export function riskGateDecision(
  sha: string,
  risk: { level: string; keys?: string[] },
): Omit<GateDecision, 'runId' | 'factoryId'> {
  if (risk.level !== 'high') return { gate: 'risk', headSha: sha, outcome: 'pass', reason: null };
  return { gate: 'risk', headSha: sha, outcome: 'hold', reason: risk.keys?.[0] ?? 'high-risk' };
}

/**
 * The triage gate's outcome for what triage decided (openspec
 * factory-gate-outcomes): ready passes; asking, a spec or a split holds the
 * run for a person; already done or not actionable ends it. `none` (triage
 * never ran) records nothing.
 */
export function triageGateOutcome(decision: string): 'pass' | 'hold' | 'fail' | null {
  if (decision === 'ready') return 'pass';
  if (decision === 'needs_info' || decision === 'needs_spec' || decision === 'too_big') {
    return 'hold';
  }
  if (decision === 'already_done' || decision === 'not_actionable') return 'fail';
  return null;
}

/**
 * The CI gate's decision for one `wait_ci` result (openspec
 * factory-gate-outcomes): green (or no checks) passes, any other verdict
 * fails with it as the reason. Null when it is no CI round (a stop, an access
 * error), as `countCiResult`.
 */
export function ciGateOutcome(
  result: ActionResult,
): { outcome: 'pass' | 'fail'; reason: string } | null {
  const verdict = CI_VERDICT.safeParse(result.metadata?.verdict);
  if (!verdict.success) return null;
  const passed = VERDICT_COUNTERS[verdict.data] === null;
  return { outcome: passed ? 'pass' : 'fail', reason: verdict.data };
}

export function outcomeResult(threadId: string, outcome: ThreadOutcome): ActionResult {
  if (outcome.status === 'completed') {
    return { ok: true, output: outcome.output, metadata: { threadId } };
  }
  return {
    ok: false,
    error: outcome.reason ?? `The agent thread ended ${outcome.status}.`,
    metadata: { threadId, status: outcome.status },
  };
}

/**
 * Whether the base branch `baseRef` requires the host's merge queue. A host
 * without one (`queue: null`) requires it for no base.
 */
export function hostQueueRequired(
  port: Pick<FactoryPullRequests, 'queue'>,
  pr: FactoryPullRequestRef,
  baseRef: string,
): ResultAsync<boolean, HostAccessError> {
  return port.queue ? port.queue.required(pr, baseRef) : okAsync(false);
}
