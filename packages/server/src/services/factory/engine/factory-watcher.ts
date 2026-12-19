/**
 * Server-owned issue-factory watcher (change issue-factory, phase 2; flows in
 * factory-flow-execution).
 *
 * Holds one polling job per enabled factory and, on each tick, resolves the
 * project's GitHub repo, queues its open labelled issues in automatic mode
 * (behind the issues sent to the factory), then admits from that queue, in
 * order, the issues not blocked by an unfinished issue
 * (`factory-dependencies.ts`), as many as the concurrency cap leaves free, all
 * started together — and runs each run's flow as the ENABLING user (`factory-flow-runs.ts`): its agent steps are
 * threads started through `startThreadOnRunner` — the same path interactive
 * threads take, so runner isolation and the project ↔ runner binding apply
 * unchanged. Each admitted issue becomes a `factory_runs` row; a run in flight
 * whose flow is not running in this process (a restart) is resumed by the
 * next tick.
 *
 * Single-instance assumption: every
 * server process that calls `startFactoryWatcher` polls every factory.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import { contractOf, type FactoryTrigger } from '@funny/shared/contracts/factory';
import { errorMessage } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';

import { audit } from '../../../lib/audit.js';
import { log } from '../../../lib/logger.js';
import { projectRole } from '../../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../../middleware/project-access.js';
import { serverActivities } from '../../activities/server-activities.js';
import { sendPush } from '../../web-push.js';
import {
  deleteLease,
  dropExpired,
  leaseHolders,
  putLease,
} from '../../workflow-engine/lease-store.js';
import { prNumberOf } from '../host/index.js';
import {
  checkLaneConflicts,
  createLaneFinishing,
  createLaneFinishReport,
  createLaneSync,
  createFactoryLanesRepository,
} from '../lanes/index.js';
import { createRoleRunner } from '../role-runner/index.js';
import {
  createFactoryIncidentsRepository,
  createFactorySentinel,
  issueChangedSince,
  setFactorySpecHost,
} from '../roles/index.js';
import { checkLaneConflictsOnRunner, type FactoryStepJobBody } from '../runner-jobs/index.js';
import {
  createFactoryRunsRepository,
  IN_FLIGHT_STATES,
  threadsOf,
  type FactoryRunView,
} from '../runs/index.js';
import {
  watchFinishedLanes,
  disableFactory,
  getWatchedFactory,
  listWatchedFactories,
  type WatchedFactory,
  createFactoryTriggersRepository,
  MISSED_OCCURRENCE_MS,
  type FactoryTriggersRepository,
} from '../settings/index.js';
import { accountPauseOf } from './factory-account-limit.js';
import { startChangeRelay, stopChangeRelay } from './factory-change-relay.js';
import { integrateEarly, integrateStacked } from './factory-early-watch.js';
import { createFactoryFlowRuns } from './factory-flow-runs.js';
import { laneAgent, laneFinishAnalyst } from './factory-lane-agent.js';
import { sweepLaneCommentsOf } from './factory-lane-comment-sweep.js';
import { measureFactory } from './factory-measures.js';
import { factoryBlockedReason } from './factory-missing-base.js';
import { closeFinishedParents } from './factory-parent-close.js';
import { sweepPrCommentsOf } from './factory-pr-comment-sweep.js';
import { sentinelRoleThreads } from './factory-role-threads.js';
import { createSpecHost } from './factory-spec-host.js';
import {
  cleanupFactoryWorktrees,
  cancelRegressionProofOnRunner,
  pollRegressionProofOnRunner,
  sendFactoryFollowUp,
  cancelFactoryStepOnRunner,
  pollFactoryStepOnRunner,
  startFactoryStepOnRunner,
  startRegressionProofOnRunner,
  stopFactoryThreads,
} from './factory-thread-requests.js';
import { admitWork } from './factory-watcher-admission.js';
import { resolveTargetMode, resolveTickDefinition } from './factory-watcher-definition.js';
import { reconcileParked } from './factory-watcher-parked.js';
import {
  cleanupMergedFor,
  closeSupersededFor,
  launchFor,
  reportBlocked,
  type CreatePoll,
  type FactoryProofService,
  type FactoryEngine,
  type FactoryTarget,
  type FactoryWatcherContext,
  type FactoryWatcherDeps,
  type LaunchMode,
  type TickHolds,
  setupStatusFor,
  stageAgentOf,
} from './factory-watcher-state.js';
import { enterTickPhase, runTick } from './factory-watcher-tick.js';

export { MAX_ATTEMPTS } from '../admission/index.js';
export type {
  CreatePoll,
  FactoryEngine,
  FactoryTarget,
  FactoryWatcherDeps,
} from './factory-watcher-state.js';

/** How often each factory polls GitHub while the server is up. */
const POLL_INTERVAL_MS = 60 * 1000;

/** The production poll. `unref` keeps the timer from holding the process open. */
const startIntervalPoll: CreatePoll = (onTick) => {
  const timer = setInterval(() => void onTick(), POLL_INTERVAL_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
};

/**
 * The watcher running in this process, or null. The one process-wide holder:
 * the watcher's parts take the context as an argument, and only the exported
 * entry points below read it.
 */
let current: FactoryWatcherContext | null = null;

// ── Lifecycle ────────────────────────────────────────────────────

export async function startFactoryWatcher(d: FactoryWatcherDeps): Promise<void> {
  stopFactoryWatcher();
  const repository = d.runs ?? createFactoryRunsRepository();
  const proofService: FactoryProofService =
    d.proof ??
    ((userId, _threadId) => ({
      startProof: (tid, body) => startRegressionProofOnRunner(d.ports, userId, tid, body),
      pollProof: (tid, proofId) => pollRegressionProofOnRunner(d.ports, userId, tid, proofId),
      cancelProof: (tid, proofId) => cancelRegressionProofOnRunner(d.ports, userId, tid, proofId),
    }));
  const steps =
    d.steps ??
    ((userId: string) => ({
      startStep: (tid: string, body: FactoryStepJobBody) =>
        startFactoryStepOnRunner(d.ports, userId, tid, body),
      pollStep: (tid: string, stepId: string) =>
        pollFactoryStepOnRunner(d.ports, userId, tid, stepId),
      cancelStep: (tid: string, stepId: string) =>
        cancelFactoryStepOnRunner(d.ports, userId, tid, stepId),
    }));
  // The flows' callbacks reach the context, made right after them.
  const flows = createFactoryFlowRuns({
    steps,
    setupStatus: setupStatusFor(d),
    runs: repository,
    github: d.github,
    launch: launchFor(d),
    waitThread: d.waitThread,
    lastThreadMessage: d.lastThreadMessage,
    accountPauses: d.accountPauses,
    loadFlow: d.loadFlow,
    notify: d.notify,
    gate: d.gate,
    proof: proofService,
    reportBlocked: (factoryId, reason) => reportBlocked(w, factoryId, reason),
    stopThreads: (userId, threadIds) => stopFactoryThreads(d.ports, userId, threadIds),
    cleanupMerged: (userId, threadIds) => cleanupMergedFor(d, userId, threadIds),
    closeSuperseded: (runId, repo) => closeSupersededOf(w, runId, repo),
    cleanupUnchanged: (userId, threadIds) =>
      d.cleanupUnchanged
        ? d.cleanupUnchanged(userId, threadIds)
        : cleanupFactoryWorktrees(d.ports, userId, threadIds, d.browserEvents, {
            keepUnsaved: true,
          }),
    cleanupRoleThread: async (userId, threadId) => {
      await cleanupFactoryWorktrees(d.ports, userId, [threadId], d.browserEvents, {
        keepUnsaved: true,
        reason: 'review-finished',
      });
    },
    followUp:
      d.followUp ??
      ((userId, threadId, content, expectedBranch, options) =>
        sendFactoryFollowUp(d.ports, userId, threadId, content, expectedBranch, options)),
  });
  const w: FactoryWatcherContext = {
    deps: d,
    runs: repository,
    proofs: proofService,
    flows,
    jobs: new Map(),
    busy: new Set(),
    tickPhases: new Map(),
    blockedReasons: new Map(),
    reproving: new Map(),
    stopped: false,
  };
  current = w;
  startChangeRelay(w);
  setFactorySpecHost(
    createSpecHost(d, repository, async (factory) => (w.stopped ? null : targetOf(w, factory))),
  );
  for (const factory of await listWatchedFactories([...IN_FLIGHT_STATES])) schedule(w, factory);
  // Reconcile any in-flight factory flow setups on server start and periodically.
  const reconcileFlowSetups = d.reconcileFlowSetups;
  if (!d.createPoll && reconcileFlowSetups) {
    void reconcileFlowSetups().catch((cause: unknown) =>
      log.warn('Initial factory flow setup reconciliation failed', {
        namespace: 'factory',
        error: errorMessage(cause),
      }),
    );
    const setupJob = startIntervalPoll(async () => {
      try {
        await reconcileFlowSetups();
      } catch (cause: unknown) {
        log.warn('Periodic factory flow setup reconciliation failed', {
          namespace: 'factory',
          error: errorMessage(cause),
        });
      }
    });
    w.jobs.set('__flow_setup_reconcile__', setupJob);
  }
  log.info('Issue factory watcher started', { namespace: 'factory', jobs: w.jobs.size });
}

export function stopFactoryWatcher(): void {
  stopChangeRelay();
  const w = current;
  current = null;
  if (!w) return;
  w.stopped = true;
  for (const job of w.jobs.values()) job.stop();
  w.jobs.clear();
  w.busy.clear();
  w.tickPhases.clear();
  w.blockedReasons.clear();
  for (const controller of w.reproving.values()) controller.abort();
  w.reproving.clear();
  w.flows.stopAll();
  setFactorySpecHost(null);
}

/** Re-read a factory and (re)schedule it — call after a settings change. */
export async function rescheduleFactory(id: string): Promise<void> {
  const w = current;
  if (!w) return;
  unscheduleFactory(w, id);
  const factory = await getWatchedFactory(id);
  if (factory && !w.stopped) schedule(w, factory);
}

/** Stop polling a factory — called internally after it is disabled or re-scheduled. */
function unscheduleFactory(w: FactoryWatcherContext, id: string): void {
  w.jobs.get(id)?.stop();
  w.jobs.delete(id);
}

/** Number of scheduled polls (diagnostics / tests). */
export function scheduledFactoryCount(): number {
  return current?.jobs.size ?? 0;
}

/**
 * Look at a factory now instead of at its next poll, scheduling it if it was
 * not polled (a paused factory whose run was retried or taken over).
 */
async function pokeFactory(id: string): Promise<void> {
  const w = current;
  if (!w) return;
  if (!w.jobs.has(id)) {
    const factory = await getWatchedFactory(id);
    if (!factory || w.stopped) return;
    schedule(w, factory);
  }
  await tick(w, id);
}

/**
 * A member splits `run`, parked because its issue is too large: open the
 * parts triage proposed as issues of the factory's repository, as the
 * enabler (see `splitParked`). The issues opened, or why nothing was.
 */
async function splitParkedFactoryRun(run: FactoryRunView): Promise<Result<number[], string>> {
  const w = current;
  if (!w) return err('The issue factory is not running on this server.');
  if (run.issueNumber === null) return err('The run has no issue to split.');
  const factory = await getWatchedFactory(run.factoryId);
  if (!factory) return err('The factory is not enabled.');
  const target = await targetOf(w, factory);
  if ('reason' in target) return err(target.reason);
  const issue = await w.deps.github.getIssue(
    { repo: target.repo, ownerId: factory.userId, projectId: factory.projectId },
    run.issueNumber,
  );
  if (issue.isErr()) return err(`The issue could not be read: ${issue.error.message}`);
  return w.flows.splitParked({
    factory,
    repo: target.repo,
    mode: target.mode,
    issue: issue.value,
    run,
  });
}

function schedule(w: FactoryWatcherContext, factory: WatchedFactory): void {
  if (w.jobs.has(factory.id)) return;
  const job = (w.deps.createPoll ?? startIntervalPoll)(() => tick(w, factory.id));
  w.jobs.set(factory.id, job);
}

/** One poll (`runTick`): never overlapped by the next one, never rejecting. */
function tick(w: FactoryWatcherContext, id: string): Promise<void> {
  return runTick(w, id, () => fire(w, id));
}

async function resolveOwnIncident(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  incidents: Map<string, string>,
): Promise<string | null> {
  if (incidents.size === 0) return null;
  const ownBase = (
    await w.deps.github.defaultBranch({
      repo,
      ownerId: factory.userId,
      projectId: factory.projectId,
    })
  ).unwrapOr(null);
  return ownBase ? (incidents.get(ownBase) ?? null) : (incidents.values().next().value ?? null);
}

async function runEnabledSteps(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: LaunchMode,
  { ownIncident, incidents, accountPause }: TickHolds,
): Promise<void> {
  // A broken "Merge into" branch is not carried into the lanes (D6).
  enterTickPhase(w, factory.id, 'lane sync');
  if (!ownIncident) await syncLanes(w, factory, repo, mode);
  // Once a day, the lanes are tried against each other on the enabler's runner (D7).
  await checkLanesAgainstEachOther(w, factory);
  enterTickPhase(w, factory.id, 'triggers');
  // The enabler's agents cannot run while their account's limit holds: no trigger fires.
  if (!ownIncident && !accountPause) await queueDueTriggers(w, factory);
  enterTickPhase(w, factory.id, 'admission');
  await admitWork(w, factory, repo, mode, incidents, accountPause);
}

async function fire(w: FactoryWatcherContext, id: string): Promise<void> {
  if (w.stopped) return;
  // Re-read so a disable or an edit that raced the tick is honored.
  const factory = await getWatchedFactory(id);
  if (!factory || !(await hasWork(w, factory))) {
    unscheduleFactory(w, id);
    return;
  }
  w.flows.noteFactory(factory);
  // Resuming and admitting both act as the enabler: both need their access.
  enterTickPhase(w, id, 'enabler access');
  if (!(await enablerCanStillSteer(w, factory))) return;
  enterTickPhase(w, id, 'target');
  const target = await resolveTarget(w, factory);
  if (!target) return;
  // Reached the repository as the enabler: nothing blocks the factory (until
  // the listing or a launch below says otherwise), unless its base branch is
  // broken after a factory merge: then only that base pauses (openspec
  // factory-lanes, D6).
  enterTickPhase(w, id, 'base branches');
  const incidents = await superviseBases(w, factory, target.repo, target.mode);
  const ownIncident = await resolveOwnIncident(w, factory, target.repo, incidents);
  // The enabler's account usage limit pauses every factory of theirs (openspec
  // factory-account-limit-pause, D4): moved along here, then it holds admissions.
  const holds = { ownIncident, incidents, accountPause: await accountPauseOf(w, factory) };
  await reportBlocked(
    w,
    factory.id,
    await factoryBlockedReason(w, factory, target.repo, ownIncident, holds.accountPause),
  );
  enterTickPhase(w, id, 'parked runs');
  await reconcileParked(w, factory, target.repo);
  enterTickPhase(w, id, 'pull request comments');
  await sweepPrCommentsOf(w, factory, target.repo, target.mode);
  // A lane's finish pull request: its review decision, and its comments as follow-up issues.
  await sweepLaneCommentsOf(w, factory, target.repo, target.mode, laneRows);
  await measureFactory(w, factory, target.repo, target.mode, holds.accountPause !== null);
  enterTickPhase(w, id, 'answered issues');
  await retriageAnswered(w, factory, target.repo);
  await closeParentsOf(w, factory, target.repo);
  enterTickPhase(w, id, 'resume runs');
  await resumeRuns(w, factory, target.repo, target.mode);
  enterTickPhase(w, id, 'early integration');
  await watchEarlyIntegration(w, factory, target.repo);
  // A lane whose final pull request merged is finished before its sync is looked at.
  enterTickPhase(w, id, 'finished lanes');
  await watchFinishedLanes(
    { github: w.deps.github, lanes: laneRows, activities: w.deps.activities ?? serverActivities },
    {
      factoryId: factory.id,
      reader: { repo: target.repo, ownerId: factory.userId, projectId: factory.projectId },
    },
  );
  if (!factory.enabled) return;
  enterTickPhase(w, id, 'flow definition');
  const effective = await resolveTickDefinition(w, factory, target.repo);
  if (effective) await runEnabledSteps(w, effective, target.repo, target.mode, holds);
}

/**
 * Advance the sync of each of the factory's lanes with the branch it merges
 * into by one step (openspec factory-lanes, D4), as the enabler. The reader
 * carries no run's base: "the base" here is the factory's own branch.
 */
async function syncLanes(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: LaunchMode,
): Promise<void> {
  const laneBranches = w.deps.github.laneBranches;
  if (!laneBranches) return;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const github = w.deps.github;
  const branches = laneBranches(reader);
  const activities = w.deps.activities ?? serverActivities;
  await createLaneSync(
    {
      lanes: laneRows,
      branches,
      pullRequests: github.pullRequests,
      baseBranch: async (lane) =>
        lane.baseBranch ?? (await github.defaultBranch(reader)).unwrapOr(null),
      activities,
      mergeTurn: {
        holders: async (group) => {
          // A lease whose server stopped is not a holder.
          await dropExpired(group, Date.now());
          return leaseHolders(group);
        },
        take: (group, holder, until) => putLease(group, holder, Date.now(), until),
        release: (group, holder) => deleteLease(group, holder),
      },
      agent: laneAgent(w.deps, factory, mode, 'lane_sync'),
    },
    { factoryId: factory.id, reader },
  ).tick();
  // A finish whose picks conflicted: its agent, then its pull request (D8).
  const reports = github.laneReports?.(reader);
  const finishAgent = laneAgent(w.deps, factory, mode, 'lane_finish');
  await createLaneFinishing(
    { lanes: laneRows, branches, reports, agent: finishAgent, activities },
    { reader },
  ).tick(factory.id);
  // An open finish pull request's description: its CI and its analysis, as they come.
  if (reports) {
    await createLaneFinishReport({
      lanes: laneRows,
      reports,
      analyst: laneFinishAnalyst(w.deps, factory, mode),
    }).tick(factory.id);
  }
}

const laneRows = createFactoryLanesRepository();

/** Factory id → when its cross-lane conflict check last failed (retried after an hour). */
const laneConflictFailures = new Map<string, number>();

/** The daily cross-lane conflict check (D7), on the enabler's runner, as the enabler. */
async function checkLanesAgainstEachOther(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
): Promise<void> {
  const ports = w.deps.ports;
  await checkLaneConflicts(
    {
      lanes: laneRows,
      check: (branches) =>
        checkLaneConflictsOnRunner(ports, factory.userId, factory.projectId, branches),
      failedAt: laneConflictFailures,
    },
    factory.id,
  );
}

/**
 * Queue one run for each schedule trigger whose occurrence has come (change
 * flow-triggers). The occurrence is taken first, as a compare-and-set, so only
 * one server instance queues it. An occurrence that is late by more than
 * `MISSED_OCCURRENCE_MS` (the server was down, or the factory paused) is
 * dropped; one whose trigger still has a run working is skipped and recorded.
 * The queued run is admitted by `admitWork`, under the factory's cap.
 */
async function queueDueTriggers(w: FactoryWatcherContext, factory: WatchedFactory): Promise<void> {
  const triggers = w.deps.triggers ?? createFactoryTriggersRepository();
  const now = (w.deps.now ?? (() => new Date()))();
  const due = await triggers.due(factory.id, now);
  if (due.isErr()) {
    log.warn('Issue factory could not read its schedule triggers', {
      namespace: 'factory',
      factoryId: factory.id,
      error: due.error.message,
    });
    return;
  }
  for (const trigger of due.value) await queueOccurrence(w, factory, trigger, triggers, now);
}

/** One due occurrence of a schedule trigger: taken, then queued, dropped or skipped. */
async function queueOccurrence(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  trigger: FactoryTrigger,
  triggers: FactoryTriggersRepository,
  now: Date,
): Promise<void> {
  const at = trigger.nextRunAt;
  if (!at) return;
  const taken = await triggers.take(trigger, at, now);
  if (taken.isErr() || !taken.value) return;
  if (now.getTime() - Date.parse(at) > MISSED_OCCURRENCE_MS) {
    log.info('Issue factory dropped a missed schedule occurrence', {
      namespace: 'factory',
      factoryId: factory.id,
      triggerId: trigger.id,
      due: at,
    });
    return;
  }
  const queued = await w.runs.enqueueIssueless({
    factoryId: factory.id,
    flowName: trigger.flowName,
    source: 'schedule',
    trigger: { id: trigger.id, name: trigger.name },
    inputs: trigger.inputs,
  });
  if (queued.isErr()) {
    log.error('Issue factory could not queue a scheduled run', {
      namespace: 'factory',
      factoryId: factory.id,
      triggerId: trigger.id,
      error: queued.error.message,
    });
    return;
  }
  // Refused by the one-run-per-trigger index: its previous run is still working.
  if (!queued.value) await recordSkippedTrigger(w, factory, trigger, at);
}

/** Tell the enabler an occurrence started no run (track-funny-actions). */
async function recordSkippedTrigger(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  trigger: FactoryTrigger,
  due: string,
): Promise<void> {
  await (w.deps.activities ?? serverActivities).recordServerActivity(
    {
      kind: 'factory.trigger_skipped',
      userId: factory.userId,
      projectId: factory.projectId,
      title: `Skipped the schedule "${trigger.name}": its previous run is still working`,
      input: { triggerId: trigger.id, flowName: trigger.flowName, due },
      origin: 'system',
    },
    { ok: true, effects: [] },
  );
}

/** Each factory's last look at its repository's base head (early integration, D8). */
const baseHeads = new Map<string, string>();
/** Each stacked run's last look at its blocker's head (D10), per factory. */
const blockerHeads = new Map<string, Map<string, string>>();

/** The factory's stacked runs' blocker heads (pruned to its candidates each tick). */
function blockerHeadsOf(factoryId: string): Map<string, string> {
  let heads = blockerHeads.get(factoryId);
  if (!heads) {
    heads = new Map();
    blockerHeads.set(factoryId, heads);
  }
  return heads;
}

/**
 * Early integration (openspec factory-integration D8): when the base moved
 * since the last tick, the factory's runs whose changes overlap it and whose
 * pull requests no longer merge integrate now, not at merge time.
 */
async function watchEarlyIntegration(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
): Promise<void> {
  const github = w.deps.github;
  const driver = w.flows;
  const repository = w.runs;
  const host = github.pullRequests.integrationFor?.({
    userId: factory.userId,
    projectId: factory.projectId,
  });
  if (!host) return;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const asked = await integrateEarly({
    lastBase: baseHeads,
    key: `${factory.id}:${repo}`,
    head: async () => (await github.defaultBranchHead(reader)).map((h) => h.sha).unwrapOr(null),
    changedPaths: async (from, to) => (await host.changedPaths(repo, from, to)).unwrapOr(null),
    candidates: async () => {
      // Only in-flight runs are candidates: read those, not the factory's history.
      const listed = await repository.inFlight(factory.id);
      if (listed.isErr()) return [];
      return listed.value.flatMap((run) => {
        const prNumber = prNumberOf(run.prUrl);
        if (prNumber === null) return [];
        const paths = run.risk?.paths ?? contractOf(run)?.likelyPaths ?? [];
        return [{ runId: run.id, prNumber, paths }];
      });
    },
    mergeable: async (prNumber) =>
      (await host.pullRequestMergeability(repo, prNumber)).map((pr) => pr.mergeable).unwrapOr(null),
    integrate: (runId) => driver.earlyIntegrate(runId),
  });
  const stacked = await integrateStacked({
    lastBlockerHead: blockerHeadsOf(factory.id),
    candidates: async () => {
      const listed = await repository.inFlight(factory.id);
      if (listed.isErr()) return [];
      const found: Array<{ runId: string; blockerPr: number }> = [];
      for (const run of listed.value) {
        const on = run.stackedOn;
        if (!on || on.retargeted) continue;
        // The blocker may be in any state (parked, ended): read it by id.
        const blocker =
          listed.value.find((other) => other.id === on.runId) ??
          (await repository.get(on.runId)).unwrapOr(null);
        const blockerPr = prNumberOf(blocker?.prUrl ?? null);
        if (blockerPr !== null) found.push({ runId: run.id, blockerPr });
      }
      return found;
    },
    blockerHead: async (prNumber) =>
      (await host.pullRequestMergeability(repo, prNumber)).map((pr) => pr.headSha).unwrapOr(null),
    integrate: (runId) => driver.earlyIntegrate(runId),
  });
  for (const { runId, outcome } of [...asked, ...stacked]) {
    log.info('Issue factory early integration', {
      namespace: 'factory',
      factoryId: factory.id,
      runId,
      outcome,
    });
  }
}

/**
 * The sentinel's look at every base branch with a recent factory merge or open
 * incident for this tick (change factory-lanes, D6): maps each broken base
 * branch to its incident reason.
 */
async function superviseBases(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: LaunchMode,
): Promise<Map<string, string>> {
  const d = w.deps;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const sentinel = createFactorySentinel(
    {
      incidents: d.incidents ?? createFactoryIncidentsRepository(),
      agent: () => stageAgentOf(d, factory, 'sentinel'),
      recentMerges: async (ofRepo, since) => {
        const merged = await w.runs.mergedSince(ofRepo, since);
        if (merged.isErr()) return [];
        return merged.value.flatMap((run) =>
          run.prUrl && run.issueNumber !== null
            ? [
                {
                  issueNumber: run.issueNumber,
                  prUrl: run.prUrl,
                  mergedAt: run.completedAt ?? run.startedAt,
                  userId: run.userId,
                  baseBranch: run.baseBranch,
                },
              ]
            : [],
        );
      },
      defaultBranch: async () => {
        const branch = await d.github.defaultBranch(reader);
        return branch.isOk() ? branch.value : null;
      },
      branchState: async (branch) => {
        const state = await d.github.branchState(reader, branch);
        return state.isOk() ? state.value : null;
      },
      mergeState: async (prNumber) => {
        const state = await d.github.mergeCommitState(reader, prNumber);
        return state.isOk() ? state.value : null;
      },
      cleared: clearedRedCommits,
      roles: createRoleRunner(sentinelRoleThreads(d, factory)),
      revert: async (prNumber, text) => {
        const reverted = await d.github.revertPullRequest(reader, prNumber, text);
        return reverted.isOk() ? ok({ url: reverted.value.url }) : err(reverted.error);
      },
      notify: d.notify ?? sendPush,
      mode,
    },
    factory,
    repo,
  );
  return sentinel.superviseBases();
}

/**
 * Red base commits the sentinel found were no factory merge's, kept so a tick
 * does not read the same merge commits again. Bounded: the oldest go first.
 */
const clearedRedCommits = new (class extends Set<string> {
  override add(key: string): this {
    if (this.size >= 500) {
      // SAFETY: size >= 500 just held, so the iterator's first step yields a stored key.
      this.delete(this.values().next().value as string);
    }
    return super.add(key);
  }
})();

/**
 * Runs parked on their issue (`needs_info`) whose issue changed since triage
 * asked, or was closed: back in the queue, where admission triages an open one
 * again when a slot is free and drops a closed one. An issue that cannot be
 * read now is looked at again next tick.
 */
async function retriageAnswered(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
): Promise<void> {
  const waiting = await w.runs.needingInfo(factory.id);
  if (waiting.isErr()) return;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  for (const run of waiting.value) {
    if (run.issueNumber === null) continue;
    const issue = await w.deps.github.getIssue(reader, run.issueNumber);
    if (issue.isErr()) continue;
    const answered =
      issue.value.state === 'closed' || issueChangedSince(run.triage, issue.value.updatedAt);
    if (!answered) continue;
    const moved = await w.runs.retriage(run);
    if (moved.isOk() && moved.value) {
      log.info('Issue factory triages an issue again: it changed', {
        namespace: 'factory',
        factoryId: factory.id,
        runId: run.id,
        issue: run.issueNumber,
      });
    }
  }
}

/**
 * Close the issues whose work went to other issues once those are all closed
 * (`factory-parent-close.ts`), so the issues they block can start.
 */
async function closeParentsOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
): Promise<void> {
  const all = await w.runs.list(factory.id);
  if (all.isErr()) return;
  await closeFinishedParents(
    {
      github: w.deps.github,
      activities: w.deps.activities ?? serverActivities,
      recordTriage: async (runId, triage) => {
        const saved = await w.runs.update(runId, { triage });
        if (saved.isErr()) {
          log.warn('Issue factory could not mark a closed parent issue', {
            namespace: 'factory',
            runId,
            error: saved.error.message,
          });
        }
      },
    },
    { repo, ownerId: factory.userId, projectId: factory.projectId },
    all.value,
  );
}

/**
 * An enabled factory, or a paused one with runs still in flight or a parked run
 * whose pull request a person may still merge or close (see `reconcileParked`).
 */
async function hasWork(w: FactoryWatcherContext, factory: WatchedFactory): Promise<boolean> {
  if (factory.enabled) return true;
  const active = await w.runs.countActive(factory.id);
  if (active.isErr() || active.value > 0) return true;
  const awaiting = await w.runs.awaitingPullRequest(factory.id);
  return awaiting.isErr() || awaiting.value.length > 0;
}

/**
 * Where the factory's runs execute: the enabler's "factory in sandbox" choice
 * and the project's repository, or why it cannot run now. With it on, the
 * threads run in the enabler's sandbox; it is NOT downgraded to a worktree
 * when sandboxes cannot be launched here (issue text is untrusted input, and
 * the enabler chose isolation): the factory then waits.
 */
async function targetOf(w: FactoryWatcherContext, factory: WatchedFactory): Promise<FactoryTarget> {
  const target = await resolveTargetMode(w, factory.userId, factory.projectId);
  if ('reason' in target) return target;
  const { mode } = target;
  const repo = await w.deps.github.resolveRepo(factory.userId, factory.projectId);
  if (!repo) {
    return {
      reason:
        "Waiting for your runner: the project's repository could not be read (is your runner online, and does the project have a GitHub origin?).",
    };
  }
  return { mode, repo };
}

/** The tick's target, or null (logged, and reported as the factory's block). */
async function resolveTarget(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
): Promise<{ mode: LaunchMode; repo: string } | null> {
  const target = await targetOf(w, factory);
  if ('reason' in target) {
    log.info('Issue factory tick skipped', {
      namespace: 'factory',
      factoryId: factory.id,
      projectId: factory.projectId,
      reason: target.reason,
    });
    await reportBlocked(w, factory.id, target.reason);
    return null;
  }
  return target;
}

/** `closeSupersededFor` for a run of any factory: its factory and, unless given, its repository. */
async function closeSupersededOf(
  w: FactoryWatcherContext,
  runId: string,
  repo?: string,
): Promise<void> {
  const run = (await w.runs.get(runId)).unwrapOr(null);
  const factory = run ? await getWatchedFactory(run.factoryId) : null;
  if (!factory) return;
  if (repo) return closeSupersededFor(w, factory, repo, runId);
  const target = await targetOf(w, factory);
  if ('reason' in target) return;
  return closeSupersededFor(w, factory, target.repo, runId);
}

/**
 * The factory runs as its enabler, so it may only start threads while they
 * still hold `steer` on the project — re-checked every tick, since a role can
 * be lowered or a member removed after the factory was turned on. When they
 * lost it, the factory is turned off (and audited) instead of acting for them.
 */
async function enablerCanStillSteer(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
): Promise<boolean> {
  const check = w.deps.checkAccess ?? defaultCheckAccess;
  if (await check(factory.userId, factory.projectId)) return true;
  await disableFactory(factory.id);
  unscheduleFactory(w, factory.id);
  await stopOpenRuns(w, factory);
  // The enabler sees why their factory stopped (track-funny-actions).
  await (w.deps.activities ?? serverActivities).recordServerActivity(
    {
      kind: 'factory.disabled',
      userId: factory.userId,
      projectId: factory.projectId,
      title: 'Turned the issue factory off: you can no longer start threads in this project',
      input: { reason: 'access-lost' },
      origin: 'system',
    },
    { ok: true, effects: [{ effect: 'factory-disabled', target: factory.projectId }] },
  );
  audit({
    action: 'factory.disabled_access_lost',
    actorId: factory.userId,
    detail: `Factory for project ${factory.projectId} turned off: its enabler can no longer start threads there`,
    meta: { factoryId: factory.id, projectId: factory.projectId },
  });
  return false;
}

/** Stop every run of a factory that lost its enabler's access: nothing acts for them now. */
async function stopOpenRuns(w: FactoryWatcherContext, factory: WatchedFactory): Promise<void> {
  const listed = await w.runs.listOpen(factory.id);
  if (listed.isErr()) return;
  const open = listed.value;
  for (const run of open) w.flows.stop(run.id);
  await w.runs.stopMany(open.map((run) => run.id));
  await stopFactoryThreads(
    w.deps.ports,
    factory.userId,
    open.flatMap((run) => threadsOf(run)),
  );
}

async function defaultCheckAccess(userId: string, projectId: string): Promise<boolean> {
  return (await decideProjectAccess(projectRole, 'steer', projectId, userId)) === null;
}

/**
 * Resume every run in flight whose flow is not running in this process — the
 * server restarted, or an earlier attempt to resume it stopped. The provider
 * replays the agent steps already recorded, so nothing starts twice.
 */
async function resumeRuns(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: LaunchMode,
): Promise<void> {
  if (w.stopped) return;
  const inFlight = await w.runs.inFlight(factory.id);
  if (inFlight.isErr()) return;
  for (const run of inFlight.value) {
    if (w.flows.isActive(run.id)) continue;
    if (run.issueNumber === null) {
      void w.flows.start({ factory, repo, mode, issue: null, run });
      continue;
    }
    const issue = await w.deps.github.getIssue(
      { repo, ownerId: factory.userId, projectId: factory.projectId },
      run.issueNumber,
    );
    if (issue.isErr()) {
      log.warn('Issue factory run could not be resumed: its issue is unreadable', {
        namespace: 'factory',
        runId: run.id,
        issue: run.issueNumber,
        error: issue.error.message,
      });
      continue;
    }
    // Not awaited: a resumed flow may wait on a thread or on CI for hours, and
    // the tick must stay free (`isActive` keeps a second start out).
    void w.flows.start({ factory, repo, mode, issue: issue.value, run });
  }
}

/** The engine of the watcher running in this process: it holds nothing of its own. */
export const processFactoryEngine: FactoryEngine = {
  github: () => current?.deps.github ?? null,
  runnerPorts: () => current?.deps.ports ?? null,
  browserEvents: () => current?.deps.browserEvents,
  stopFlow: (runId) => current?.flows.stop(runId),
  poke: pokeFactory,
  splitParked: splitParkedFactoryRun,
  checkTarget: async (factory) => (current ? targetOf(current, factory) : null),
};
