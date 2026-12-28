/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * For tests only (openspec factory-step-capabilities, D7): the factory's
 * action provider on a test host described flat (`StepTestHost`, the
 * dependency bag the provider took before the capabilities). Production
 * builds the capabilities in `build.ts`.
 *
 * Every optional host member becomes a required one. Where the step tells
 * "absent" from a value, the capability keeps `null`; otherwise it takes the
 * fallback the step used before, named next to the member.
 */

import {
  DEFAULT_MAX_LOW_RISK_LINES,
  type FactoryApprovalGap,
  type FactoryApprovalMove,
  type FactoryAutoMerge,
  type FactoryChangeKind,
  type FactoryMergeApproval,
  type FactoryReviewVerdict,
  type FactoryRoleThread,
  type FactoryRunMetrics,
  type FactorySpec,
  type FactoryStackedOn,
  type FactoryStageAgents,
  type FactoryTriage,
} from '@funny/shared/contracts/factory';
import { EMPTY_INTEGRATE_CONFIG, type IntegrateConfig } from '@funny/workflows';
import type { ActionProvider } from '@funny/workflows/compiler';
import { err, ok, type Result } from 'neverthrow';

import type { StartedThread, StartThreadError } from '../../../runner-thread-launcher.js';
import {
  roleThreadWait,
  type LastTurn,
  type ThreadOutcome,
  type WaitAfter,
} from '../../../thread-waits/thread-waits.js';
import type { ProjectAgentDefaults, StepOverrides } from '../../flow/index.js';
import { prNumberOf, type FactoryHost, type FactoryIssueText } from '../../host/index.js';
import type { FactoryProofDeps } from '../../proof/index.js';
import {
  createRoleRunner,
  type RoleAgent,
  type RoleRunner,
  type RoleThreads,
} from '../../role-runner/index.js';
import type { BusyPaths, FactorySplitDeps, SpecAgent } from '../../roles/index.js';
import type { FactoryStepDeps } from '../../runner-jobs/index.js';
import type {
  FactoryRunScope,
  FactoryRunStage,
  GateDecision,
  GateEvent,
  RegressionProofRecord,
  UpdateRunInput,
} from '../../runs/index.js';
import { createFactoryActionProvider } from '../factory-action-provider.js';
import type { FlowSettings } from '../factory-action-provider/core.js';
import {
  runReaderOf,
  type FactoryContinuation,
  type FactoryLaunchBody,
  type StepOptionsEntry,
} from '../factory-action-provider/shared.js';
import type { ApprovalMove } from '../factory-approval-carry.js';
import type { EarlyIntegration } from '../factory-early-integration.js';
import type { FactoryQueuePort } from '../factory-queue-port.js';
import type { BlockerState } from '../factory-stacking.js';
import type { KeptWorktree } from '../factory-thread-requests.js';
import type {
  RunCoordination,
  RunGates,
  RunIssue,
  RunPullRequest,
  RunRecord,
  RunThreads,
  StepCapabilities,
  StepRole,
  WorktreePreparation,
} from './index.js';
import { runPullRequestBody } from './pull-request.js';

/**
 * The bag's function as it is, or one that answers `fallback`. Either way a
 * caller awaits it in as many turns as `(await deps.x?.()) ?? fallback` took,
 * so what runs concurrently (an early review) starts when it did.
 */
function orElse<A extends unknown[], R>(
  fn: ((...args: A) => Promise<R> | PromiseLike<R>) | undefined,
  fallback: R,
): (...args: A) => Promise<R> {
  return fn ? (...args) => Promise.resolve(fn(...args)) : () => Promise.resolve(fallback);
}

/** The step capabilities of a run on a test host. */
export function capabilitiesOfTestHost(deps: StepTestHost): StepCapabilities {
  return {
    record: recordOfHost(deps),
    threads: threadsOfHost(deps),
    issue: issueOfHost(deps),
    pullRequest: pullRequestOfHost(deps),
    gates: gatesOfHost(deps),
    coordination: coordinationOfHost(deps),
  };
}

function recordOfHost(deps: StepTestHost): RunRecord {
  const { scope } = deps;
  return {
    scope,
    stored: {
      threadIds: deps.threadIds,
      prUrl: deps.prUrl,
      metrics: deps.metrics ?? null,
      reviews: deps.reviews ?? [],
      regressionProof: deps.storedProof ?? null,
      triage: deps.triage ?? null,
      admittedAt: deps.admittedAt ?? null,
      launchStartedAt: deps.launchStartedAt,
      specValidation: deps.specValidation ?? [],
      approvedSpec: deps.approvedSpec ?? null,
    },
    // `deps.legacyReplay ?? true` in `threads.ts`.
    legacyReplay: deps.legacyReplay ?? true,
    write: (input) => deps.record(input),
    // Absent (tests): the state is written like any other progress.
    enterStage: async (stage: FactoryRunStage) => {
      if (deps.enterStage) return (await deps.enterStage(stage)) ?? null;
      await deps.record({ state: stage === 'review' ? 'reviewing' : 'merging' });
      return null;
    },
    noteStepOptions: orElse(deps.recordStepOptions, undefined),
    noteRefusedHosts: orElse(deps.recordRefusedHosts, undefined),
    noteRoleThread: orElse(deps.recordRoleThread, undefined),
    gates: {
      decided: orElse(deps.gateDecided, undefined),
      resolved: orElse(deps.gateResolved, undefined),
    },
    approval: {
      approved: orElse(deps.mergeApproved, false),
      current: orElse(deps.mergeApproval, null),
      carry: orElse(deps.carryMergeApproval, false),
      noteGap: orElse(deps.noteApprovalGap, undefined),
      moved: orElse(deps.onApprovalMoved, undefined),
    },
  };
}

function threadsOfHost(deps: StepTestHost): RunThreads {
  const { scope } = deps;
  /** The role threads of `roles.ts` before step 1: one runner per role. */
  const runners = new Map<StepRole, RoleRunner>();
  const roleRunner = (role: StepRole): RoleRunner => {
    const known = runners.get(role);
    if (known) return known;
    const offBranch = deps.continuation?.followUpOffBranch;
    const followUp =
      offBranch && deps.continuation
        ? { send: offBranch, completedAt: deps.continuation.completedAt }
        : undefined;
    const find = role === 'triage' ? deps.findTriageThread : deps.findReviewThread;
    const threads: RoleThreads = {
      launch: deps.launch,
      find: async (prefix, since) => (await find?.(prefix, since)) ?? null,
      // A role's answer left in a turn that never ended is taken, and its thread stopped.
      wait: roleThreadWait(deps.waitRoleThread ?? deps.waitThread, deps.abandon, scope),
      finalMessage: async (threadId) => (await deps.lastThreadMessage?.(threadId)) ?? null,
      followUp,
      abandon: deps.abandon,
      release: deps.releaseRoleWorkspace,
      noted: async (threadId, agent) => deps.recordRoleThread?.(role, threadId, agent),
    };
    const runner = createRoleRunner(threads, { runId: scope.runId });
    runners.set(role, runner);
    return runner;
  };
  return {
    launch: (body) => deps.launch(body),
    find: (titlePrefix, since) => deps.findLaunched(titlePrefix, since),
    abandon: orElse(deps.abandon, undefined),
    wait: (threadId, signal, after) => deps.waitThread(threadId, signal, after),
    continuation: deps.continuation ?? null,
    lastMessage: orElse(deps.lastThreadMessage, null),
    lastTurn: orElse(deps.lastTurn, null),
    // `threads.ts` skips reading the agent's error without it.
    lastError: deps.lastAgentError ?? null,
    refusedHosts: deps.refusedHosts ?? null,
    agentOptions: {
      overrides: orElse(deps.stepOverrides, {}),
      project: deps.projectDefaults ?? null,
      stageAgents: orElse(deps.stageAgents, {}),
    },
    removeUnchanged: orElse(deps.removeUnchangedWorktrees, []),
    role: roleRunner,
    steps: deps.steps ?? null,
    proof: deps.proof ?? null,
    preparation: deps.preparation ?? null,
  };
}

function issueOfHost(deps: StepTestHost): RunIssue {
  const reader = runReaderOf(deps.scope);
  const issueNumber = deps.scope.issueNumber;
  return {
    labels: deps.issueLabels ?? [],
    currentLabels: orElse(deps.currentIssueLabels, null),
    text: orElse(deps.issueText, null),
    updatedAt: orElse(deps.issueUpdatedAt, null),
    comment: async (body) => {
      if (issueNumber === null) return err('the run has no issue');
      const posted = await deps.github.commentOnIssue(reader, issueNumber, body);
      return posted.isOk() ? ok(undefined) : err(posted.error.message);
    },
    close: deps.github.closeIssue
      ? async (reason) => {
          if (issueNumber === null) return err('the run has no issue');
          const closed = await deps.github.closeIssue!(reader, issueNumber, reason);
          return closed.isOk() ? ok(undefined) : err(closed.error.message);
        }
      : null,
    release: orElse(deps.releaseIssue, undefined),
    dropLabel: orElse(deps.dropLabel, undefined),
    split: deps.split ?? null,
  };
}

function pullRequestOfHost(deps: StepTestHost): RunPullRequest {
  const { scope } = deps;
  const reader = runReaderOf(scope);
  /** The run's pull request: found by an earlier attempt, or by this one's `create_pr`. */
  let prUrl = deps.prUrl;
  const ref = () => {
    const number = prNumberOf(prUrl);
    if (number === null) return null;
    return {
      repo: scope.repo,
      number,
      branch: scope.branch,
      userId: scope.userId,
      projectId: scope.projectId,
    };
  };
  return {
    ref,
    url: () => prUrl,
    found: (url) => {
      prUrl = url;
    },
    comment: async (body) => {
      const number = prNumberOf(prUrl);
      if (number === null) return err('the run has no pull request');
      const commented = await deps.github.commentOnIssue(reader, number, body);
      return commented.isOk() ? ok(undefined) : err(commented.error.message);
    },
    port: deps.github.pullRequests,
    find: () => deps.github.findPullRequest(reader, scope.branch),
    branchAhead: () => deps.github.branchAhead(reader, scope.branch, deps.startBranch ?? undefined),
    retarget: deps.retarget ?? null,
    body: runPullRequestBody(deps.github.pullRequests, ref),
    defaultBranch: deps.defaultBranch ?? null,
    missingBase: deps.missingBase ?? null,
    startBranch: deps.startBranch ?? null,
  };
}

function gatesOfHost(deps: StepTestHost): RunGates {
  return {
    policy: {
      // `classifyRisk` adds none without them, and counts the default limit.
      sensitivePaths: deps.sensitivePaths ?? [],
      maxLowRiskLines:
        deps.maxLowRiskLines === undefined ? DEFAULT_MAX_LOW_RISK_LINES : deps.maxLowRiskLines,
      sizeIgnoredPaths: deps.sizeIgnoredPaths ?? [],
      // Only `all` is read; anything else merges low-risk changes only.
      autoMerge: deps.autoMerge ?? 'low_risk',
      approvalAdjustMaxLines: deps.approvalAdjustMaxLines ?? 0,
    },
    lintCleanup: orElse(deps.lintCleanup, false),
    changeKind: orElse(deps.changeKind, 'behavior' as const),
    unhandledComments: orElse(deps.unhandledComments, false),
  };
}

function coordinationOfHost(deps: StepTestHost): RunCoordination {
  return {
    paths: {
      // Triage checks no paths without both.
      busy: deps.busyPaths ? () => deps.busyPaths!() : null,
      ignored: [],
      mergedSince: orElse(deps.mergedPathsSince, []),
      hold: deps.holdForPaths ? (blockers, triage) => deps.holdForPaths!(blockers, triage) : null,
      // `factory-triage.ts`: without it the work runs directly.
      exclusive: (work) => (deps.exclusive ? deps.exclusive(work) : work()),
    },
    otherPullRequests: orElse(deps.otherPullRequests, []),
    // The reviewer takes no slot without it.
    reviewSlot: orElse(deps.reviewSlot, () => {}),
    queue: deps.queue ?? null,
    stacking: {
      stackedOn: deps.stackedOn ?? null,
      blockerState: deps.blockerState ?? null,
    },
    registerEarly: (early) => deps.registerEarly?.(early),
    onChangeSize: (lines) => deps.onChangeSize?.(lines),
    spec: {
      enabled: deps.specStep ?? false,
      start: orElse(deps.startSpec, undefined),
    },
  };
}

/**
 * A host the provider runs on in a test, described flat: the dependency bag
 * the provider took before openspec factory-step-capabilities. Tests only;
 * production builds the capabilities in `build.ts`.
 */
export interface StepTestHost {
  scope: FactoryRunScope;
  /** Thread ids the run's agent steps already started, in order (a resumed run). */
  threadIds: string[];
  /** The run's pull request, when an earlier attempt found it. */
  prUrl: string | null;
  /** The run's integration counters so far (a resumed or retried run keeps counting). */
  metrics?: FactoryRunMetrics;
  /** The issue's labels (for require_test: labels). */
  issueLabels?: string[];
  /** The factory's own sensitive path globs (they make a change high risk). */
  sensitivePaths?: readonly string[];
  /** The factory's size limit for a low-risk change; null: the size gate is off. */
  maxLowRiskLines?: number | null;
  /**
   * Whether a member marked the run as a lint cleanup, read from the row when
   * a commit is classed (a member may mark it while the run waits).
   */
  lintCleanup?: () => Promise<boolean>;
  /** The kind of change the run is taken as (default `behavior`). */
  changeKind?: () => Promise<FactoryChangeKind>;
  /** Whether the run's pull request has comments not acted on (default: none). */
  unhandledComments?: () => Promise<boolean>;
  /** The factory's globs left out of a change's size. */
  sizeIgnoredPaths?: readonly string[];
  /** Which reviewed changes the factory merges by itself (default: only low-risk ones). */
  autoMerge?: FactoryAutoMerge;
  /**
   * Whether a member approved merging `sha` although it is high risk, read
   * when the merge gate runs (the approval is written while the run waits).
   */
  mergeApproved?: (sha: string) => Promise<boolean>;
  /** The member's merge approval the run has, of whatever commit; read like `mergeApproved`. */
  mergeApproval?: () => Promise<FactoryMergeApproval | null>;
  /**
   * Move a member's merge approval of `from` to `to`: a merge of `from` with
   * the base branch that settled nothing (as the review and the proof move),
   * or, with `move`, a commit whose change `approvalCovers` found covered.
   * True when the approval moved.
   */
  carryMergeApproval?: (
    from: string,
    to: string,
    move?: Pick<FactoryApprovalMove, 'kind' | 'lines' | 'files' | 'baseFiles'>,
  ) => Promise<boolean>;
  /**
   * Record on the merge approval of `approved` why it does not cover a later
   * commit and what differs (openspec factory-merge-fewer-bounces, D2).
   */
  noteApprovalGap?: (approved: string, gap: FactoryApprovalGap) => Promise<void>;
  /** The largest adjustment an approval follows, in lines (default 0: only the same change). */
  approvalAdjustMaxLines?: number;
  /** An approval moved to another commit: record it for the member who approved. */
  onApprovalMoved?: (move: ApprovalMove) => Promise<void>;
  /** The review verdicts the run already has (a resumed run). */
  reviews?: readonly FactoryReviewVerdict[];
  /** The regression proof the run already has (a resumed run). */
  storedProof?: RegressionProofRecord | null;
  /** What the run already stores of its triage (a resumed run, or one back from a path hold). */
  triage?: FactoryTriage | null;
  /** Whether the run's flow has a `spec` step (openspec factory-spec-node): triage may answer `needs_spec`. */
  specStep?: boolean;
  /** Start the spec writer of a run the `spec` step parked. */
  startSpec?(agent: SpecAgent): Promise<void>;
  /** The validation checklist of the run's approved spec, for its reviewer; empty without one. */
  specValidation?: readonly string[];
  /** The run's approved spec, for its reviewer; null without one. */
  approvedSpec?: FactorySpec | null;
  /** The newest triage thread of this run by its title prefix, since `since`. */
  findTriageThread?(titlePrefix: string, since: string): Promise<string | null>;
  /** The likely paths of the factory's other runs in progress, by issue. */
  busyPaths?(): Promise<BusyPaths[]>;
  /** The issue's labels now; unreadable (null) by default. */
  currentIssueLabels?(): Promise<readonly string[] | null>;
  /** When the run's issue last changed, by GitHub's clock; null when unreadable. */
  issueUpdatedAt?(): Promise<string | null>;
  /** The run's issue as text, for the read-only roles (they have no network); null when unreadable. */
  issueText?(): Promise<FactoryIssueText | null>;
  /** Leave the slot and wait in the queue behind `blockers` (from `triaging` only), storing `triage`. */
  holdForPaths?(blockers: number[], triage: FactoryTriage): Promise<boolean>;
  /** The paths changed by the factory's runs merged into this run's base branch after `at`. */
  mergedPathsSince?(at: string): Promise<string[]>;
  /** Open a too-large issue's parts as issues (the factory's `split` setting); absent: comment the split. */
  split?: FactorySplitDeps;
  /** Run `work` alone among the factory's runs (triage's contract and path check). */
  exclusive?<T>(work: () => Promise<T>): Promise<T>;
  /** When the run was admitted: review threads from before are not this run's. */
  admittedAt?: string;
  /** The newest review thread of this run by its title prefix, since `since`. */
  findReviewThread?(titlePrefix: string, since: string): Promise<string | null>;
  /** Take one of the factory's review slots (its `review` stage limit); resolves with its release. */
  reviewSlot?(holder: string, signal: AbortSignal): Promise<() => void>;
  /** The URLs of the factory's other open pull requests (the reviewer is told about them). */
  otherPullRequests?(): Promise<string[]>;
  /**
   * Move the run into its review or merge step: a compare-and-set on the
   * stored state (`enterStage` of the runs repository). Absent (tests): the
   * state is written like any other progress. A string refuses the step.
   */
  enterStage?(stage: FactoryRunStage): Promise<string | null | void>;
  /** Proof start/poll through the runner. */
  proof?: FactoryProofDeps;
  /** Factory steps (a flow's command, integrate) start/poll through the runner. */
  steps?: FactoryStepDeps;
  /** A preparing run's held thread and slot (openspec worktree-setup-queue); none: no preparing. */
  preparation?: WorktreePreparation;
  /**
   * The merge queue (openspec factory-integration D2): when `merge` leads a
   * batch of the merge group, the members are tested and merged with it.
   * Absent: every merge takes the serial path.
   */
  queue?: FactoryQueuePort;
  /** The run this one is stacked on (openspec factory-integration D10), or null. */
  stackedOn?: FactoryStackedOn | null;
  /**
   * The branch the run starts from when a send chose another than the one it
   * merges into (`startBranchOf`); null or absent, it starts from its base.
   */
  startBranch?: string | null;
  /** Where the blocker of a stacked run stands. */
  blockerState?: () => Promise<BlockerState>;
  /** Point the run's pull request at another base branch (a stacked run, once its blocker landed). */
  retarget?: (base: string) => Promise<Result<void, string>>;
  /** Receives the run's early integration (D8), for the watcher to ask when the base moves. */
  registerEarly?(early: EarlyIntegration): void;
  /** The pull request's size in changed lines, once read: the merge queue's order (D11). */
  onChangeSize?(lines: number): void;
  /** `.funny/integrate.yaml` as the flow was loaded with it: what `integrate` regenerates and checks. */
  integrateConfig?: IntegrateConfig;
  /**
   * The flow has an `integrate` step: a conflict `merge` sends back goes to it
   * first, so only the conflicts it cannot settle reach the implementing agent.
   */
  flowIntegrates?: boolean;
  /** The implementing thread's last assistant message (the "no change" explanation). */
  lastThreadMessage?: (threadId: string) => Promise<string | null>;
  /** Remove a triage or review thread's worktree once its answer is stored (only when unchanged). */
  releaseRoleWorkspace?: (threadId: string) => Promise<void>;
  /** The last error the thread's agent reported since `since` (a failed turn's cause). */
  lastAgentError?: (threadId: string, since: string) => Promise<string | null>;
  /** The flow's per-stage environment (`.funny/factory.yaml` `stages`). */
  flowStages?: FlowSettings['stages'];
  /** The kinds of change the flow's proof step allows (default: none). */
  flowChangeKinds?: FlowSettings['changeKinds'];
  /** The hosts the sandbox refused a thread's commands since `since`. */
  refusedHosts?: (threadId: string, since: string) => Promise<string[]>;
  recordRefusedHosts?: (
    stepId: string,
    threadId: string,
    hosts: readonly string[],
  ) => Promise<void>;
  /** How a thread's last turn ended; unknown (null) by default. */
  lastTurn?: (threadId: string) => Promise<LastTurn | null>;
  /**
   * Remove the run's worktrees on the enabler's runner (a "no change" run keeps
   * no checkout), except the ones holding work that exists nowhere else
   * (uncommitted files, unpushed commits), which are returned.
   */
  removeUnchangedWorktrees?: () => Promise<KeptWorktree[]>;
  /**
   * Set when the run was interrupted while starting its next agent thread:
   * that step first looks for the thread it may have started.
   */
  launchStartedAt: string | null;
  /**
   * A factory thread of the enabler whose title starts with `titlePrefix`
   * (`[Factory] #N `, stable even if the issue is renamed) created since
   * `since`, if any.
   */
  findLaunched(titlePrefix: string, since: string): Promise<string | null>;
  /** Stop a thread this run started after it was stopped (a launch racing the stop). */
  abandon?(threadId: string): Promise<void>;
  /** Start a thread on the enabler's runner (`startThreadOnRunner` for the enabler). */
  launch(body: FactoryLaunchBody): Promise<Result<StartedThread, StartThreadError>>;
  /** Resolves with the thread's terminal status (or why it never will reach one). */
  waitThread(threadId: string, signal: AbortSignal, after?: WaitAfter): Promise<ThreadOutcome>;
  /** The triage and review threads' wait, which may report `idle` (`waitRoleThread` of the flow runs). */
  waitRoleThread?(threadId: string, signal: AbortSignal, after?: WaitAfter): Promise<ThreadOutcome>;
  /** Continue the first thread for later agent steps; without it each step starts a thread. */
  continuation?: FactoryContinuation;
  /**
   * The factory's step overrides now. Read at each agent step, so a change
   * saved mid-run reaches the steps that have not started yet.
   */
  stepOverrides?: () => Promise<StepOverrides>;
  /** The factory's own-stage agent choices now (openspec factory-stage-agents). */
  stageAgents?: () => Promise<FactoryStageAgents>;
  /** The project's agent defaults (provider, model, effort), under the flow's. */
  projectDefaults?: ProjectAgentDefaults;
  /** Record the options a step ran with, once it has its thread. */
  recordStepOptions?: (entry: StepOptionsEntry) => Promise<void>;
  /** A gate's decision on the run (openspec factory-gate-outcomes); absent: dropped. */
  gateDecided?: (decision: Omit<GateDecision, 'runId' | 'factoryId'>) => Promise<void>;
  /** What got the run past a held gate; absent: dropped. */
  gateResolved?: (event: GateEvent) => Promise<void>;
  /**
   * Record a role thread (triage, review) as soon as it starts or is adopted,
   * before it answers; a thread already recorded is not added twice.
   */
  recordRoleThread?: (
    role: FactoryRoleThread['role'],
    threadId: string,
    agent?: RoleAgent,
  ) => Promise<void>;
  /** Take only the factory's label off the run's issue, so it is not admitted again. */
  dropLabel?: () => Promise<void>;
  github: Pick<
    FactoryHost,
    'findPullRequest' | 'pullRequests' | 'branchAhead' | 'commentOnIssue' | 'closeIssue'
  >;
  /**
   * Hand the issue back to a person after a run that ended with no change:
   * take it out of the factory's label queue and mark it for triage. Best
   * effort; the run ends with no change either way.
   */
  releaseIssue?: () => Promise<void>;
  /**
   * The repository's default branch. A worktree run starts from the remote's
   * copy of it, so the pull request holds the agent's commits only: not the
   * branch the enabler's checkout happens to be on, nor their unpushed commits.
   * Absent (tests): the runner picks the base.
   */
  defaultBranch?: () => PromiseLike<Result<string, { message: string }>>;
  /** The run's base when GitHub says it is gone (`RunPullRequest.missingBase`). */
  missingBase?: () => Promise<string | null>;
  /** Write the run's progress; ignored once the run is terminal (e.g. stopped). */
  record(input: UpdateRunInput): Promise<void>;
  /**
   * Replay agent steps by call order from `threadIds` (the run has no journal
   * rows). Default true; false when the engine's journal resumes the run.
   */
  legacyReplay?: boolean;
  signal: AbortSignal;
}

/** The factory action provider on a test host. */
export function testProvider(host: StepTestHost): ActionProvider {
  return createFactoryActionProvider({
    ...capabilitiesOfTestHost(host),
    flow: {
      integrate: host.integrateConfig ?? EMPTY_INTEGRATE_CONFIG,
      integrates: host.flowIntegrates ?? false,
      stages: host.flowStages ?? null,
      changeKinds: host.flowChangeKinds ?? [],
    },
    signal: host.signal,
  });
}
