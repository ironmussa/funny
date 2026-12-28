/**
 * The issue-factory watcher's process state (`factory-watcher.ts`): its
 * dependencies, the repositories it acts through while it runs, and the
 * helpers every part of the watcher shares.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import type { ConcurrencyGate } from '@funny/pipelines';
import type { FactoryOwnStage, FactoryUsageHold } from '@funny/shared/contracts/factory';
import { errorMessage } from '@funny/shared/errors';
import { and, eq } from 'drizzle-orm';
import { type Result } from 'neverthrow';

import { db } from '../../../db/index.js';
import { projectSandboxSettings } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import type { CreationPayload } from '../../../modules/threads/index.js';
import { type ServerActivities } from '../../activities/server-activities.js';
import {
  startThreadOnRunner,
  type RunnerPorts,
  type StartedThread,
  type StartThreadError,
  type StartThreadInput,
} from '../../runner-thread-launcher.js';
import type { ThreadRuntimeMode } from '../../thread-sandboxes/project-sandbox-settings.js';
import type { WaitThread } from '../../thread-waits/thread-waits.js';
import type { CiLimitPause } from '../admission/index.js';
import { type FactoryFlow, type FactoryFlowError, type ResolvedAgent } from '../flow/index.js';
import { type FactoryHost } from '../host/index.js';
import type { FactoryIncidentsRepository } from '../roles/index.js';
import { readSetupStatusOnRunner } from '../runner-jobs/index.js';
import {
  createFactoryRunsRepository,
  type AccountPause,
  type AccountPausesRepository,
  type FactoryRunView,
} from '../runs/index.js';
import {
  factoryStageAgent,
  setFactoryBlocked,
  type WatchedFactory,
  type FactoryTriggersRepository,
} from '../settings/index.js';
import type { FactoryThreadMode, StepAgentBody } from './factory-action-provider.js';
import {
  createFactoryFlowRuns,
  type FactoryFlowRunsDeps,
  type FactoryRunJob,
  type NotifyOutcome,
  type WaitingNotice,
} from './factory-flow-runs.js';
import { closeSupersededPullRequests } from './factory-superseded.js';
import {
  type BrowserEventsPort,
  cleanupFactoryWorktrees,
  type KeptWorktree,
} from './factory-thread-requests.js';

/** A repeating poll — a real interval in production, a fake in tests. */
export interface FactoryPoll {
  stop(): void;
}

/** `onTick` settles when the tick is done and never rejects. */
export type CreatePoll = (onTick: () => Promise<void>) => FactoryPoll;

export interface FactoryWatcherDeps {
  ports: RunnerPorts;
  github: FactoryHost;
  runs?: ReturnType<typeof createFactoryRunsRepository>;
  createPoll?: CreatePoll;
  /**
   * Settles in-flight guided flow setups (`factory-flow-setup-live.ts`), on start
   * and on the watcher's timer. Injected so the watcher does not import the
   * setup service, which reads the watcher's ports.
   */
  reconcileFlowSetups?: () => Promise<void>;
  /**
   * Retry a run parked on CI that a GitHub limit kept from running, at its CI
   * step only (`factory-run-control.ts` `resumeBlockedCi`): true when it went
   * back in flight. Injected so the watcher does not import the run control,
   * which imports the watcher. Absent: such runs wait for a person.
   */
  resumeBlockedCi?: (run: FactoryRunView) => Promise<boolean>;
  /** Launcher override for tests. */
  launch?: typeof startThreadOnRunner;
  /** Access check override for tests; defaults to `steer` via the server's role resolver. */
  checkAccess?: (userId: string, projectId: string) => Promise<boolean>;
  /** Records what the watcher does on its own (default: the server's activities). */
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  /**
   * Start a sandbox thread for the enabler (the sandbox thread launcher of
   * `thread-sandboxes`, with their own connection). Without it a sandbox
   * runtime is skipped, never run elsewhere.
   */
  launchSandbox?: (
    userId: string,
    body: CreationPayload,
  ) => Promise<Result<StartedThread, StartThreadError>>;
  /**
   * Why sandbox threads cannot start on this server now (e.g. its commit is not
   * pushed, so a sandbox cannot install the runner), or null. A factory that
   * runs in a sandbox is blocked with this reason instead of admitting runs
   * that would fail to launch. Absent: not checked.
   */
  sandboxUnavailable?: () => Promise<string | null>;
  /** Override for tests of `runsPushedCommits` (whether the thread is isolated in a sandbox). */
  runsPushedCommits?: (threadId: string) => Promise<boolean>;
  /** Runtime resolver override for tests; defaults to the enabler's `factory_sandbox` choice. */
  resolveRuntime?: (userId: string, projectId: string) => Promise<ThreadRuntimeMode>;
  /** Thread wait override for tests; defaults to the DB status plus the terminal signal. */
  waitThread?: WaitThread;
  /** Last assistant message override for tests; defaults to the stored one. */
  lastThreadMessage?: (threadId: string) => Promise<string | null>;
  /** Incidents repository override for tests; defaults to the database's. */
  incidents?: FactoryIncidentsRepository;
  /** Account-limit pauses override for tests; defaults to the database's. */
  accountPauses?: AccountPausesRepository;
  /**
   * The agent of one of the factory's own stages (openspec factory-stage-agents);
   * defaults to `factoryStageAgent` (the factory's choice, then the project's
   * defaults). Tests replace it.
   */
  stageAgent?: (
    factory: WatchedFactory,
    stage: FactoryOwnStage,
  ) => Promise<Result<ResolvedAgent, string>>;
  /** Follow-up override for tests; defaults to a message on the thread's runner, as the enabler. */
  followUp?: (
    userId: string,
    threadId: string,
    content: string,
    expectedBranch?: string,
    /** The step's agent options, carried on the message body. */
    options?: Partial<StepAgentBody>,
  ) => Promise<Result<void, string>>;
  /** Where the merged-run cleanup tells the enabler's browsers about the cleared threads. */
  browserEvents?: BrowserEventsPort;
  /** Merged-run cleanup override for tests; defaults to `cleanupFactoryWorktrees`. */
  cleanupMerged?: (userId: string, threadIds: string[]) => Promise<void>;
  /** "No change" cleanup override for tests; defaults to `cleanupFactoryWorktrees` keeping unsaved work. */
  cleanupUnchanged?: (userId: string, threadIds: string[]) => Promise<KeptWorktree[]>;
  /** Merged-outside cleanup override for tests; defaults to the enabler's runner, keeping unsaved work. */
  cleanupMergedOutside?: (userId: string, threadIds: string[]) => Promise<void>;
  /** Notification override for tests; defaults to Web Push. */
  notify?: (userId: string, message: WaitingNotice) => Promise<NotifyOutcome>;
  /** Flow loader override for tests; defaults to the default branch, then the built-ins. */
  loadFlow?: (job: FactoryRunJob) => Promise<Result<FactoryFlow, FactoryFlowError>>;
  /** Proof service override for tests; defaults to runner thread requests. */
  proof?: FactoryFlowRunsDeps['proof'];
  /** Factory step override for tests; defaults to the enabler's runner. */
  steps?: FactoryFlowRunsDeps['steps'];
  /** Setup status override for tests; with `prepareWorktrees`, the enabler's runner. */
  setupStatus?: FactoryFlowRunsDeps['setupStatus'];
  /**
   * Prepare a run's implement worktree before it takes a slot (`preparing`,
   * openspec worktree-setup-queue). The server turns it on; off in tests
   * unless they give `setupStatus`.
   */
  prepareWorktrees?: boolean;
  /** The flows' concurrency gate (tests); default: database leases. */
  gate?: ConcurrencyGate;
  /** Schedule triggers repository override for tests; defaults to the database's. */
  triggers?: FactoryTriggersRepository;
  /** Clock override for tests (schedule triggers). */
  now?: () => Date;
}

/** The proof service of a thread, as the enabler (the watcher's, or the test's). */
export type FactoryProofService = NonNullable<FactoryWatcherDeps['proof']>;

/**
 * What a running watcher acts through, and what it keeps while it runs: one
 * per `startFactoryWatcher`, dropped by `stopFactoryWatcher`. The watcher's
 * parts take it as an argument; nothing reads it from module state.
 */
export interface FactoryWatcherContext {
  deps: FactoryWatcherDeps;
  runs: ReturnType<typeof createFactoryRunsRepository>;
  /** Set right after the context is made: the flows' callbacks need the context. */
  flows: ReturnType<typeof createFactoryFlowRuns>;
  proofs: FactoryProofService;
  /** Each scheduled factory's poll. */
  jobs: Map<string, FactoryPoll>;
  /** Factories with a tick in progress: a slow tick is never overlapped by the next one. */
  busy: Set<string>;
  /** What each tick in progress is doing and since when, for the log of a slow tick. */
  tickPhases: Map<string, TickPhase>;
  /** Last reason written per factory, so a steady state writes nothing each tick. */
  blockedReasons: Map<string, string | null>;
  /** What the last tick found of GitHub limits on each factory's CI (`factory-ci-limit.ts`). */
  ciLimits: Map<string, CiLimitLook>;
  /** Parked runs whose moved head is being proved, by run id. */
  reproving: Map<string, AbortController>;
  /**
   * Set by `stopFactoryWatcher`: a tick still running finds the watcher
   * stopped and acts no further (it used to find its dependencies gone).
   */
  stopped: boolean;
}

/** The parked runs that say GitHub does not run the CI, and the pause they make (null: none). */
export interface CiLimitLook {
  runIds: ReadonlySet<string>;
  pause: CiLimitPause | null;
}

/**
 * What holds a tick's admissions: incidents on base branches, the enabler's
 * account limit, GitHub limits on the repository's CI, the enabler's account
 * usage at the factory's threshold.
 */
export interface TickHolds {
  ownIncident: string | null;
  incidents: Map<string, string>;
  accountPause: AccountPause | null;
  ciLimit: CiLimitPause | null;
  usageHold: FactoryUsageHold | null;
}

/** The part of a tick in progress. */
export interface TickPhase {
  phase: string;
  /** When the tick started and when it entered `phase` (epoch ms). */
  tickAt: number;
  phaseAt: number;
}

/** The thread modes phase 2 can launch. */
export type LaunchMode = FactoryThreadMode;

/** Where a factory's runs execute now, or why they cannot. */
export type FactoryTarget = { mode: LaunchMode; repo: string } | { reason: string };

/**
 * What the factory's run control, queue and flow setup act through: the
 * running watcher's ports and controls (openspec factory-admission-decision,
 * D8). Each answers as "not running" when no watcher runs in this process.
 */
export interface FactoryEngine {
  /** The GitHub side the watcher reads through. */
  github(): FactoryHost | null;
  /** The runner ports the watcher acts through. */
  runnerPorts(): RunnerPorts | null;
  /** Where the watcher tells the enabler's browsers about changed threads. */
  browserEvents(): BrowserEventsPort | undefined;
  /** Stop driving a run's flow in this process (the run was stopped). */
  stopFlow(runId: string): void;
  /**
   * Look at a factory now instead of at its next poll, scheduling it if it was
   * not polled (a paused factory whose run was retried or taken over).
   */
  poke(factoryId: string): Promise<void>;
  /**
   * A member splits `run`, parked because its issue is too large: open the
   * parts triage proposed as issues, as the enabler. The issues opened, or why
   * nothing was.
   */
  splitParked(run: FactoryRunView): Promise<Result<number[], string>>;
  /**
   * Where a factory's runs would execute right now, checked live (a send must
   * not trust a `blockedReason` up to a poll old). Null when no watcher runs.
   */
  checkTarget(factory: WatchedFactory): Promise<FactoryTarget | null>;
}

/** Record why the factory cannot make progress (null: it can), when it changed. */
export async function reportBlocked(
  w: Pick<FactoryWatcherContext, 'blockedReasons'>,
  factoryId: string,
  reason: string | null,
): Promise<void> {
  const { blockedReasons } = w;
  if (blockedReasons.has(factoryId) && blockedReasons.get(factoryId) === reason) return;
  blockedReasons.set(factoryId, reason);
  await setFactoryBlocked(factoryId, reason).catch((cause: unknown) =>
    log.warn('Failed to record why an issue factory is blocked', {
      namespace: 'factory',
      factoryId,
      error: errorMessage(cause),
    }),
  );
}

/**
 * Remove the worktrees of a stopped or on-hold run merged outside the factory,
 * keeping the ones with uncommitted changes or unpushed commits.
 */
export function cleanupMergedOutsideFor(
  d: FactoryWatcherDeps,
  userId: string,
  threadIds: string[],
): Promise<void> {
  return d.cleanupMergedOutside
    ? d.cleanupMergedOutside(userId, threadIds)
    : cleanupFactoryWorktrees(d.ports, userId, threadIds, d.browserEvents, {
        keepUnsaved: true,
        reason: 'merged',
      }).then(() => undefined);
}

/** Remove a merged run's worktrees: the test override, else on the enabler's runner. */
export function cleanupMergedFor(
  d: FactoryWatcherDeps,
  userId: string,
  threadIds: string[],
): Promise<void> {
  return d.cleanupMerged
    ? d.cleanupMerged(userId, threadIds)
    : cleanupFactoryWorktrees(d.ports, userId, threadIds, d.browserEvents).then(() => undefined);
}

/**
 * Close the issue of a run that merged into a lane's branch, with a comment
 * naming the branch (openspec factory-lanes, D9). GitHub acts on `Closes #N`
 * only when a pull request merges into the default branch, so a lane's task
 * would stay open after its work merged. A run on the factory's own branch is
 * left to GitHub, as before. An issue that is closed already gets no second
 * comment. Best effort: a failure is logged, and the run stays merged.
 */
async function closeLaneIssue(
  deps: FactoryWatcherDeps,
  factory: WatchedFactory,
  repo: string,
  run: Pick<FactoryRunView, 'id' | 'lane' | 'baseBranch'> & { issueNumber: number },
): Promise<void> {
  if (!run.lane || !run.baseBranch || !deps.github.closeIssue) return;
  const github = deps.github;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const issue = await github.getIssue(reader, run.issueNumber);
  if (issue.isOk() && issue.value.state === 'closed') return;
  const base = factory.baseBranch || 'the base branch';
  const told = await github.commentOnIssue(
    reader,
    run.issueNumber,
    `Merged into \`${run.baseBranch}\`, the branch of the lane \`${run.lane}\`. It reaches \`${base}\` when the lane is finished.`,
  );
  const closed = await github.closeIssue!(reader, run.issueNumber);
  const failure = closed.isErr() ? closed.error.message : told.isErr() ? told.error.message : null;
  if (failure) {
    log.warn('Issue factory could not close the issue of a run merged into a lane', {
      namespace: 'factory',
      runId: run.id,
      issue: run.issueNumber,
      lane: run.lane,
      error: failure,
    });
    return;
  }
  log.info('Issue factory closed the issue of a run merged into a lane', {
    namespace: 'factory',
    runId: run.id,
    issue: run.issueNumber,
    lane: run.lane,
  });
}

/**
 * The run `runId` merged: close the pull requests of the issue's earlier runs
 * that ended without merging (openspec factory-close-superseded-prs), as the
 * factory's enabler on `repo`. Best effort: it logs and never throws.
 */
export async function closeSupersededFor(
  w: Pick<FactoryWatcherContext, 'deps' | 'runs'>,
  factory: WatchedFactory,
  repo: string,
  runId: string,
): Promise<void> {
  const github = w.deps.github;
  const repository = w.runs;
  try {
    const merged = (await repository.get(runId)).unwrapOr(null);
    if (!merged || merged.state !== 'merged' || merged.issueNumber === null) return;
    await closeLaneIssue(w.deps, factory, repo, { ...merged, issueNumber: merged.issueNumber });
    const all = await repository.list(merged.factoryId);
    if (all.isErr()) return;
    const outcomes = await closeSupersededPullRequests(
      {
        owner: { userId: factory.userId, projectId: factory.projectId, repo },
        runs: all.value,
        pullRequests: github.pullRequests,
      },
      merged,
    );
    if (outcomes.length === 0) return;
    log.info('Issue factory closed the pull requests a merged run superseded', {
      namespace: 'factory',
      factoryId: factory.id,
      runId,
      issue: merged.issueNumber,
      outcomes,
    });
  } catch (error: unknown) {
    log.warn('Issue factory could not close the pull requests a merged run superseded', {
      namespace: 'factory',
      runId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Start a run's agent thread where the enabler's runtime says: a sandbox thread
 * on their own sandbox connection, or a local / worktree thread on their runner.
 */
export function launchFor(d: FactoryWatcherDeps) {
  return async (input: StartThreadInput): Promise<Result<StartedThread, StartThreadError>> => {
    const { mode, ...body } = input.body;
    if (mode === 'sandbox' && d.launchSandbox) {
      return d.launchSandbox(input.userId, { ...body, source: 'factory' });
    }
    return (d.launch ?? startThreadOnRunner)(input, d.ports);
  };
}

/**
 * Where the enabler's factory runs on the project: in their sandbox when they
 * turned "factory in sandbox" on (with a connection), in worktrees otherwise.
 * Where their own new threads run (`mode`) does not count.
 */
export async function defaultResolveRuntime(
  userId: string,
  projectId: string,
): Promise<ThreadRuntimeMode> {
  const [row] = await db
    .select({
      factorySandbox: projectSandboxSettings.factorySandbox,
      connectionId: projectSandboxSettings.connectionId,
    })
    .from(projectSandboxSettings)
    .where(
      and(
        eq(projectSandboxSettings.projectId, projectId),
        eq(projectSandboxSettings.userId, userId),
      ),
    );
  return row?.factorySandbox === 1 && row.connectionId ? 'sandbox' : 'worktree';
}

/** The agent `stage` of `factory` starts with now, or why it must not start. */
export function stageAgentOf(
  d: FactoryWatcherDeps,
  factory: WatchedFactory,
  stage: FactoryOwnStage,
): Promise<Result<ResolvedAgent, string>> {
  return (d.stageAgent ?? factoryStageAgent)(factory, stage);
}

/**
 * Where a held thread's setup stands on the enabler's runner: the test's
 * override, else the runner when the host turned preparing on
 * (`prepareWorktrees`, openspec worktree-setup-queue), else none, and runs
 * launch their implement agent at once.
 */
export function setupStatusFor(d: FactoryWatcherDeps): FactoryFlowRunsDeps['setupStatus'] {
  if (d.setupStatus) return d.setupStatus;
  if (!d.prepareWorktrees) return undefined;
  return async (userId, threadId) => {
    const read = await readSetupStatusOnRunner(d.ports, userId, threadId);
    return read.isOk() ? read.value : null;
  };
}
