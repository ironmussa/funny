/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The parts of `factory-flow-runs.ts` that do not hold a flow run's state:
 * its job and dependency types, how a run is named and ordered in a group's
 * queue, the journal codec, the concurrency gate, and the database reads that
 * find what an interrupted launch started.
 */

import type { ConcurrencyGate, MemoryGateOptions } from '@funny/pipelines';
import type { NodeOutput, YamlPipelineContext } from '@funny/workflows/compiler';
import { and, asc, desc, eq, gte, like } from 'drizzle-orm';
import type { Result } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { messages, threads } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import { isNumber } from '../../../lib/value-guards.js';
import { recordServerActivity } from '../../activities/server-activities.js';
import type {
  StartedThread,
  StartThreadError,
  StartThreadInput,
} from '../../runner-thread-launcher.js';
import { sandboxInLine } from '../../thread-sandboxes/sandbox-queue.js';
import type { WaitThread } from '../../thread-waits/thread-waits.js';
import type { JournalCodec } from '../../workflow-engine/journal-repository.js';
import { createLeaseGate } from '../../workflow-engine/lease-gate.js';
import type { FactoryFlowContext, FactoryFlow, FactoryFlowError } from '../flow/index.js';
import type { FactoryHost, FactoryIssue } from '../host/index.js';
import type { FactoryBatchesRepository } from '../landing/index.js';
import { specMarkdown } from '../roles/index.js';
import type { FactoryStepDeps, RunnerSetupStatus } from '../runner-jobs/index.js';
import {
  REOPENED_STEP,
  type AccountPausesRepository,
  type createFactoryRunsRepository,
  type FactoryRunView,
  type UpdateRunInput,
} from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';
import type {
  FactoryProofDeps,
  FactoryThreadMode,
  StepAgentBody,
} from './factory-action-provider.js';
import { approvalMoveTitle, type ApprovalMove } from './factory-approval-carry.js';
import type { KeptWorktree } from './factory-thread-requests.js';

export interface FactoryRunJob {
  factory: WatchedFactory;
  repo: string;
  mode: FactoryThreadMode;
  /** The run's issue as GitHub has it; null for a run without one (change flow-triggers). */
  issue: FactoryIssue | null;
  run: FactoryRunView;
}

/** A merge approval the factory moved to another commit, as a row of the approver's activities. */
export function recordApprovalMove(
  move: ApprovalMove,
  projectId: string,
  issueNumber: number | null,
): Promise<void> {
  return recordServerActivity(
    {
      kind: 'factory.approval-moved',
      userId: move.userId,
      projectId,
      title: approvalMoveTitle(move, issueNumber),
      input: {
        ...(isNumber(issueNumber) && { issueNumber }),
        from: move.from,
        to: move.to,
        change: move.kind,
        lines: move.lines,
        files: move.files.slice(0, 20),
        ...(move.baseFiles.length > 0 && { baseFiles: move.baseFiles.slice(0, 20) }),
      },
      origin: 'system',
    },
    { ok: true },
  );
}

export interface FactoryFlowRunsDeps {
  runs: ReturnType<typeof createFactoryRunsRepository>;
  /** The account-limit pauses (openspec factory-account-limit-pause); the stored ones by default. */
  accountPauses?: AccountPausesRepository;
  github: FactoryHost;
  launch(input: StartThreadInput): Promise<Result<StartedThread, StartThreadError>>;
  waitThread?: WaitThread;
  /**
   * The wait of a read-only role (triage, review), which also reports an answer
   * left in a turn that never ended as `idle`. Defaults to `waitThread` when a
   * test gives one, else to the stored threads with `ROLE_QUIET_ANSWER_MS`.
   */
  waitRoleThread?: WaitThread;
  /** A thread's last assistant message (tests); defaults to the stored one. */
  lastThreadMessage?: (threadId: string) => Promise<string | null>;
  /**
   * Send a follow-up to the enabler's thread, so later agent steps continue
   * the first one; without it each agent step starts a new thread.
   */
  followUp?: (
    userId: string,
    threadId: string,
    content: string,
    expectedBranch?: string,
    /** The step's agent options, carried on the message body. */
    options?: Partial<StepAgentBody>,
  ) => Promise<Result<void, string>>;
  /** The merge queue's batches (tests); default: the database's. */
  batches?: FactoryBatchesRepository;
  /** Record why the factory cannot make progress (a run that could not start). */
  reportBlocked?: (factoryId: string, reason: string) => Promise<void>;
  /** Stop the enabler's threads (one a launch started after its run was stopped). */
  stopThreads?: (userId: string, threadIds: string[]) => Promise<void>;
  /** Remove the worktree and local branch of a merged run's threads (best effort). */
  cleanupMerged?: (userId: string, threadIds: string[]) => Promise<void>;
  /**
   * The run merged: close the pull requests of its issue's earlier runs that
   * ended without merging (best effort, never throws). `repo` when known.
   */
  closeSuperseded?: (runId: string, repo?: string) => Promise<void>;
  /**
   * The same for a run that ended without a pull request, keeping (and
   * returning) the worktrees with uncommitted files or unpushed commits.
   */
  cleanupUnchanged?: (userId: string, threadIds: string[]) => Promise<KeptWorktree[]>;
  /** Remove a triage or review thread's worktree once its answer is stored, only when unchanged. */
  cleanupRoleThread?: (userId: string, threadId: string) => Promise<void>;
  loadFlow?: (
    job: FactoryRunJob,
    context: FactoryFlowContext,
  ) => Promise<Result<FactoryFlow, FactoryFlowError>>;
  /** Regression proof start/poll through the enabler's runner. */
  proof?: (userId: string, threadId: string) => FactoryProofDeps;
  /** Time between two looks at a proof, or at its commit (tests). */
  proofPollMs?: number;
  /** How long a proof waits for a runner that is offline (tests). */
  proofOfflineGraceMs?: number;
  /** Factory steps (a flow's command, integrate) through the enabler's runner. */
  steps?: (userId: string) => FactoryStepDeps;
  /**
   * Where a thread's worktree preparation stands on the enabler's runner (a
   * preparing run's queue place); null when the runner cannot say.
   */
  setupStatus?: (userId: string, threadId: string) => Promise<RunnerSetupStatus | null>;
  /** Tell the enabler a run waits for them; defaults to Web Push. */
  notify?: (userId: string, message: WaitingNotice) => Promise<NotifyOutcome>;
  /**
   * Grants the flows' concurrency-group slots. Default: database leases shared
   * by every server instance (`createLeaseGate`), stopped by `stopAll`, so
   * `merge-{{inputs.repo}}` with limit 1 merges one pull request at a time
   * per repository however many servers run.
   */
  gate?: ConcurrencyGate;
}

/** What a notifier answers: how many devices Web Push reached, or nothing. Never read. */
export type NotifyOutcome = number | void;

export interface WaitingNotice {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** Where the flow is, kept by the flow itself (the stored `currentStep` may lag it). */
export interface FlowTrace {
  /** The last step the flow entered. */
  step: string | null;
}

/** Whether a recorded update records an agent thread: the admission tick waits for one. */
export const recordsAgentThread = (input: UpdateRunInput): boolean => input.threadIds !== undefined;

export function logFlowWarnings(job: FactoryRunJob, flow: FactoryFlow): void {
  for (const warning of flow.warnings) {
    log.warn('Issue factory flow has a warning', {
      namespace: 'factory',
      factoryId: job.factory.id,
      runId: job.run.id,
      flow: flow.name,
      path: warning.path,
      warning: warning.message,
    });
  }
}

/** Allowance for the runner's clock being behind the server's when matching a launch. */
const LAUNCH_CLOCK_SLACK_MS = 60 * 1000;

const slackBefore = (since: string) =>
  new Date(Date.parse(since) - LAUNCH_CLOCK_SLACK_MS).toISOString();

/** The thread's stored status, or null when there is no such thread. */
export async function readThreadStatus(threadId: string): Promise<string | null> {
  const [row] = await db
    .select({ status: threads.status })
    .from(threads)
    .where(eq(threads.id, threadId));
  return row?.status ?? null;
}

export async function threadCompletedAt(threadId: string): Promise<string | null> {
  const [row] = await db
    .select({ completedAt: threads.completedAt })
    .from(threads)
    .where(eq(threads.id, threadId));
  return row?.completedAt ?? null;
}

/** A user message on the thread since `since`: an interrupted follow-up reached it. */
export async function followedUpSince(threadId: string, since: string): Promise<boolean> {
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.threadId, threadId),
        eq(messages.role, 'user'),
        gte(messages.timestamp, slackBefore(since)),
      ),
    )
    .limit(1);
  // One that waits for its sandbox is not in the conversation yet.
  return Boolean(row) || sandboxInLine(threadId);
}

/**
 * The factory thread an interrupted launch started: the enabler's, in the
 * project, with the step's title, created since the launch began. One run per
 * issue is in flight and its steps run one at a time, so the title and the time
 * identify it. For a role (`role`), only a read-only thread, and the newest one
 * (an older one may be a stopped attempt): the implementing thread, whose agent
 * a role judges, is never taken for it. A runner cannot change `read_only`, nor
 * a factory thread's title.
 */
export async function findLaunchedThread(
  scope: { userId: string; projectId: string },
  titlePrefix: string,
  since: string,
  role = false,
): Promise<string | null> {
  const after = slackBefore(since);
  const [row] = await db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.userId, scope.userId),
        eq(threads.projectId, scope.projectId),
        eq(threads.source, 'factory'),
        // The prefix (`[Factory] #N `) is stable; the issue title may have changed.
        like(threads.title, `${titlePrefix}%`),
        gte(threads.createdAt, after),
        role ? eq(threads.readOnly, 1) : undefined,
      ),
    )
    .orderBy(role ? desc(threads.createdAt) : asc(threads.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/** Whether a started run has an agent working (or is done), or never started one. */
export type FactoryRunStart = 'started' | 'not-started';

/** How a run is named to a person: its issue, or its trigger (or flow) without one. */
export const subjectOf = (job: FactoryRunJob): string =>
  job.issue ? `Issue #${job.issue.number}` : `"${job.run.triggerName ?? flowOf(job)}"`;

/** Flow input name → value. */
interface FlowInputs {
  [name: string]: string;
}

/**
 * The branch a send chose for its run to start from, when it is not the one
 * the run merges into; null otherwise. A lane's run starts from its lane.
 */
export function startBranchOf(
  run: Pick<FactoryRunView, 'lane' | 'baseBranch' | 'requestedRoute'>,
): string | null {
  const start = run.requestedRoute?.startBranch;
  return !start || run.lane || start === run.baseBranch ? null : start;
}

/**
 * The flow's inputs for a run: the issue's for an issue run, what its trigger
 * recorded otherwise, then the factory's own, which always win.
 */
export function flowInputsOf(
  job: Pick<FactoryRunJob, 'repo' | 'issue'> & {
    factory: Pick<WatchedFactory, 'id'> & Partial<Pick<WatchedFactory, 'commitSpecPath'>>;
    run: Pick<FactoryRunView, 'inputs'> & Partial<Pick<FactoryRunView, 'spec'>>;
  },
  // What the host's concurrency groups are named by (the merge lane, stage limits),
  // a stacked run's blocker branch, and the branch a send chose to start from
  // (both empty otherwise).
  at: { branch: string; baseBranch: string; stackBranch?: string; startBranch?: string },
): FlowInputs {
  const subject = job.issue
    ? {
        issue_number: String(job.issue.number),
        issue_title: job.issue.title,
        issue_url: job.issue.url,
      }
    : job.run.inputs;
  return {
    ...subject,
    repo: job.repo,
    branch: at.branch,
    base_branch: at.baseBranch,
    factory_id: job.factory.id,
    stack_branch: at.stackBranch ?? '',
    start_branch: at.startBranch ?? '',
    ...specInputsOf(job),
  };
}

/** The flow inputs that carry a run's approved spec (`specInputsOf`). */
interface SpecInputs {
  spec: string;
  spec_commit_path: string;
}

/**
 * A run's approved spec for its prompts (openspec factory-spec-stage):
 * `spec`, the spec as Markdown, and `spec_commit_path`, where the factory's
 * Commit spec setting wants it committed. Both empty without an approved
 * spec, so `{{#spec}}…{{/spec}}` renders nothing.
 */
function specInputsOf(job: {
  issue?: { number: number } | null;
  factory: Partial<Pick<WatchedFactory, 'commitSpecPath'>>;
  run: Partial<Pick<FactoryRunView, 'spec'>>;
}): SpecInputs {
  const approved = job.run.spec?.approved?.spec;
  if (!approved) return { spec: '', spec_commit_path: '' };
  const dir = job.factory.commitSpecPath ?? '';
  const name = job.issue ? `issue-${job.issue.number}.md` : 'spec.md';
  return {
    spec: specMarkdown(approved, '# Approved spec'),
    spec_commit_path: dir ? `${dir}/${name}` : '',
  };
}

/** A run a retry or take-over put back in flight (it has a history). */
export const wasReopened = (job: FactoryRunJob) => job.run.currentStep === REOPENED_STEP;

/** What the thread view says about a failed run: the flow's error. */
export const failureReason = (error: string | undefined): string =>
  error?.trim() || 'The flow failed.';

/**
 * The flow the run executes: the one it recorded (chosen when the issue was
 * sent, or the factory's at admission), else the factory's for rows from
 * before runs recorded their own.
 */
export const flowOf = (job: FactoryRunJob): string => job.run.flowName ?? job.factory.flowName;

/**
 * The step outputs a journal stored: an object per step. JSON drops an
 * undefined `output`, so a missing one reads back as undefined. A `json` or
 * `error` of another shape reads as absent rather than failing the resume.
 */
const STORED_OUTPUTS = z.record(
  z.string(),
  z.object({
    output: z.json().optional(),
    json: z.record(z.string(), z.json()).optional().catch(undefined),
    error: z.string().optional().catch(undefined),
  }) satisfies z.ZodType<NodeOutput>,
);

/** The flow's step outputs by node id, as a journal stores them. */
interface StoredOutputs {
  [nodeId: string]: NodeOutput;
}

/**
 * The journal keeps the flow's step outputs; the rest of the context (the
 * provider, the progress reporter, the inputs) is this attempt's, rebuilt by
 * the server that resumes the run.
 */
export const journalCodec = (
  live: YamlPipelineContext,
): JournalCodec<YamlPipelineContext, StoredOutputs> => ({
  encode: (ctx) => ctx.outputs,
  decode: (stored) => ({ ...live, outputs: STORED_OUTPUTS.parse(stored) }),
});

/**
 * Whether a run resumes by replaying its recorded `threadIds` and launch
 * marker (the legacy path) instead of through the journal: only a run that
 * recorded a thread or a launch while its journal held nothing (one from
 * before the journal, or reopened by a retry, which clears it). A run starting
 * for the first time has neither, and must take the journaled path, or its
 * agent steps write no checkpoint: a restart during its first step then finds
 * a journal with no checkpoint and sends the step's prompt again as a
 * follow-up on the running thread, whose current turn ending is then taken
 * for the step's end (#449).
 */
export const replaysRecordedThreads = (
  journalEntries: number,
  run: Pick<FactoryRunView, 'threadIds' | 'launchStartedAt'>,
) => journalEntries === 0 && (run.threadIds.length > 0 || run.launchStartedAt !== null);

/** The gate a flow run waits on, and how to stop renewing its leases. */
interface FlowGate {
  gate: ConcurrencyGate;
  stop: () => void;
}

/** The given gate, or this server's lease gate with how to stop renewing its leases. */
export function flowGate(
  given: ConcurrencyGate | undefined,
  rules: Pick<MemoryGateOptions, 'resolveLimit' | 'priority'>,
): FlowGate {
  if (given) return { gate: given, stop: () => {} };
  const leases = createLeaseGate(rules);
  return { gate: leases, stop: () => leases.stop() };
}

/** How many runs of a factory may be inside a stage at once, unless the flow or the factory says. */
export const DEFAULT_STAGE_LIMIT = 20;

/** The concurrency group of a stage of one factory (`<node>:<factoryId>`). */
export const stageGroup = (stage: string, factoryId: string) => `${stage}:${factoryId}`;

/** Admission times are ordered as whole seconds from here (they fit a 32-bit column). */
const PRIORITY_EPOCH_MS = Date.parse('2025-01-01T00:00:00.000Z');

/**
 * A run's place among the waiters of a group: the earlier it was admitted, the
 * sooner it gets the slot. A run blocked by another issue is admitted only
 * after its blocker finished, so admission order puts it behind.
 */
export function admissionPriority(run: Pick<FactoryRunView, 'admittedAt' | 'startedAt'>): number {
  const admitted = Date.parse(run.admittedAt ?? run.startedAt);
  if (!Number.isFinite(admitted)) return 0;
  return Math.max(0, Math.floor((admitted - PRIORITY_EPOCH_MS) / 1000));
}

/** A blocker that ended in one of these will not merge: the runs stacked on it park (D10). */
export const GONE_STATES: ReadonlySet<string> = new Set(['failed', 'stopped', 'no_change']);

/**
 * Per factory, one triage contract-and-paths check at a time (in this process,
 * like the watcher), as slot writes are serialized in `factory-runs.ts`: two
 * runs triaged together would otherwise each miss the other's paths.
 */
export const pathChecks = (() => {
  const tails = new Map<string, Promise<unknown>>();
  return {
    run<T>(factoryId: string, work: () => Promise<T>): Promise<T> {
      const result = (tails.get(factoryId) ?? Promise.resolve()).then(work);
      const tail = result.catch(() => undefined);
      tails.set(factoryId, tail);
      void tail.then(() => {
        if (tails.get(factoryId) === tail) tails.delete(factoryId);
      });
      return result;
    },
  };
})();

/** A bucket's weight in a merge priority: above any admission order (seconds since 2026). */
const MERGE_BUCKET = 10_000_000_000;

/**
 * A run's place among the waiters of the merge group (openspec
 * factory-integration D11): a blocker of other runs first; then by size in
 * powers of four of its changed lines, so a much smaller change does not wait
 * behind a large one; within a size, admission order.
 */
export function mergePriority(
  admission: number,
  opts: { blocker: boolean; lines?: number },
): number {
  if (opts.blocker) return admission;
  const bucket = opts.lines && opts.lines > 1 ? Math.floor(Math.log(opts.lines) / Math.log(4)) : 0;
  return (1 + bucket) * MERGE_BUCKET + admission;
}
