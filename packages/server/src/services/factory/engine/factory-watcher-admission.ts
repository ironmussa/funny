/**
 * Admission of the issue-factory watcher (`factory-watcher.ts`): keeps the
 * factory's labelled issues in its queue and starts queued runs. Which run
 * starts and why each other one waits is decided in `admission/`
 * (`planAdmissionRound`); this file reads the facts that decision asks for,
 * stores what it answers and starts the flows.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import { sleep as interruptibleSleep } from '@funny/shared/async';
import type {
  FactoryRunRoute,
  FactoryStackedOn,
  FactoryWaitReason,
} from '@funny/shared/contracts/factory';

import { log } from '../../../lib/logger.js';
import { permanentIssueRefusals } from '../../automation-permanent-issues.js';
import {
  admissionPass,
  labelledQueueChanges,
  labelledRunsOutOfAutomaticMode,
  mayQueueAgain,
  mergeInKey,
  pauseWaitFor,
  planAdmissionRound,
  sameWaitReason,
  takesLabelledIssues,
  type AdmissionBase,
  type AdmissionFacts,
  type AdmissionNeed,
  type AdmissionPass,
  type LabelledQueueChanges,
  type QueueLimits,
  type QueuedRunVerdict,
} from '../admission/index.js';
import { loadFactoryFlow } from '../flow/index.js';
import { READY_ISSUES_PAGE } from '../github/index.js';
import {
  type FactoryIssue,
  type FactoryIssueDetail,
  type FactoryRepoReader,
  prNumberOf,
} from '../host/index.js';
import { createFactoryLanesRepository, resolveLane } from '../lanes/index.js';
import { followsFactoryBase, NO_FREE_SLOT, type FactoryRunView } from '../runs/index.js';
import { laneCiWarning, readWorkflowFiles, type WatchedFactory } from '../settings/index.js';
import { noteUnlinkedBlockers } from './factory-unlinked-blockers.js';
import { readIssuesNow, type TickReads } from './factory-watcher-reads.js';
import {
  reportBlocked,
  type FactoryWatcherContext,
  type LaunchMode,
  type TickHolds,
} from './factory-watcher-state.js';

/** How long admission waits for a run's first agent before counting it as started. */
const ADMIT_WAIT_MS = 15 * 1000;

/** The facts read this pass, filled as the decision asks for them. */
interface FactsRead extends AdmissionFacts {
  proofReady: Map<string, boolean>;
  issues: Map<number, FactoryIssueDetail | 'unreadable'>;
  bases: Map<string, AdmissionBase | { wait: FactoryWaitReason }>;
  blockers: Map<number, Awaited<ReturnType<typeof readBlockers>>>;
  mergeIn: Map<string, boolean>;
}

const noFacts = (): FactsRead => ({
  proofReady: new Map(),
  issues: new Map(),
  bases: new Map(),
  ownBranch: undefined,
  blockers: new Map(),
  mergeIn: new Map(),
});

/** What one admission pass reads through: the repository, the queue's runs, and the facts. */
interface AdmissionReads {
  factory: WatchedFactory;
  repo: string;
  reader: FactoryRepoReader;
  /** The tick's shared reads: the default branch's head. */
  tick: TickReads;
  /** The queued runs when the pass started, in order: their issues are read in batches. */
  queue: readonly FactoryRunView[];
  pass: AdmissionPass;
  facts: FactsRead;
  /** Whether a base branch contains a merge commit, read once per pass (`<branch>:<sha>`). */
  contained: Map<string, Promise<boolean>>;
  /** Whether a branch exists on GitHub (null: could not be read), read once per pass. */
  existing: Map<string, Promise<boolean | null>>;
}

/**
 * Fill the free slots from the factory's queue, in its order: the issues sent
 * to the factory and (automatic mode) its labelled issues, which each pass
 * records there first (`syncLabelledQueue`), so the queue shows every issue
 * that waits for a slot. A blocked issue is skipped, not waited on, so it does
 * not hold up the ones behind it. The runs then say which blockers their
 * issue names only in its text, also while no slot is free.
 */
export async function admitWork(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  tick: TickReads,
  mode: LaunchMode,
  holds: TickHolds,
): Promise<void> {
  if (w.stopped) return;
  const { repo } = tick.reader;
  await syncLabelledQueue(w, factory, repo);
  const facts = noFacts();
  await fillSlots(w, factory, tick, mode, holds, facts);
  // After every verdict of the tick was acted on: the notice decides nothing.
  await noteUnlinkedBlockers(w, factory.id, {
    reader: tick.reader,
    issues: facts.issues,
    blockers: facts.blockers,
    readBlockers: (issue) => readBlockers(w, tick.reader, issue),
  });
}

/** Admit from the queue into the free slots, reading into `facts` what the decision asks for. */
async function fillSlots(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  tick: TickReads,
  mode: LaunchMode,
  { incidents, accountPause: accountLimit, ciLimit, usageHold }: TickHolds,
  facts: FactsRead,
): Promise<void> {
  const { repo } = tick.reader;
  const listed = await w.runs.queue(factory.id);
  if (listed.isErr()) return;
  // Before the slots are counted: a full factory (the runs the account's limit
  // cut keep their slots) says why its queue waits too, and takes it back.
  const queue = await syncPauseWaits(w, listed.value, { accountLimit, ciLimit, usageHold });
  const slots = await freeSlots(w, factory);
  if (slots <= 0) return;
  const all = await w.runs.list(factory.id);
  if (all.isErr()) return;
  const pass = admissionPass({
    factory,
    repo,
    runs: all.value,
    incidents,
    accountLimit,
    ciLimit,
    usageHold,
    now: Date.now(),
  });
  const reads: AdmissionReads = {
    factory,
    repo,
    reader: tick.reader,
    tick,
    queue,
    pass,
    facts,
    contained: new Map(),
    existing: new Map(),
  };
  await admitQueue(w, mode, queue, slots, reads);
}

/** The waits a paused queue gives its runs. */
const PAUSE_WAITS: ReadonlySet<FactoryWaitReason['kind']> = new Set([
  'account-limit',
  'ci-limit',
  'account-usage',
]);

/**
 * Store on each queued run the limit that holds it (`pauseWaitFor`), and take
 * it off the ones no limit holds, whether or not a slot is free: once the
 * pause ends, no run behind a full factory keeps naming it. The queue as stored.
 */
async function syncPauseWaits(
  w: FactoryWatcherContext,
  queue: readonly FactoryRunView[],
  limits: QueueLimits,
): Promise<FactoryRunView[]> {
  const synced: FactoryRunView[] = [];
  for (const run of queue) {
    const waitReason = pauseWaitFor(limits, run);
    if (!waitReason && !(run.waitReason && PAUSE_WAITS.has(run.waitReason.kind))) {
      synced.push(run);
      continue;
    }
    await noteWaitReason(w, run, waitReason);
    synced.push({ ...run, waitReason });
  }
  return synced;
}

async function freeSlots(w: FactoryWatcherContext, factory: WatchedFactory): Promise<number> {
  const active = await w.runs.countActive(factory.id);
  const preparing = await w.runs.countPreparing(factory.id);
  if (active.isOk() && preparing.isOk()) {
    return admissionSlots(factory.maxConcurrent, active.value, preparing.value);
  }
  const error = active.isErr() ? active.error.message : preparing._unsafeUnwrapErr().message;
  log.warn('Issue factory could not read active runs', {
    namespace: 'factory',
    factoryId: factory.id,
    error,
  });
  return 0;
}

/**
 * How many queued runs may be admitted now (openspec worktree-setup-queue,
 * D10): a slot a ready preparing run will take is not free, and at most
 * `max` runs prepare at once (slot holders plus preparing runs stay under
 * twice `max`). Entering `preparing` never waits, so no run waits on another.
 */
export function admissionSlots(
  max: number,
  slotHolders: number,
  preparing: { preparing: number; ready: number },
): number {
  const free = max - slotHolders - preparing.ready;
  const budget = 2 * max - slotHolders - preparing.preparing;
  return Math.max(0, Math.min(free, budget));
}

/** An admitted run whose flow is starting: whether its first agent started. */
interface Launch {
  started: Promise<boolean>;
}

/**
 * Admit queued runs in queue order while slots remain. The runs admitted in
 * one round start together, so free slots fill at once instead of one launch
 * after another; the round ends when each first agent started (or
 * `ADMIT_WAIT_MS` passed). A launch that failed gives its slot back, and the
 * next round offers it to the runs behind.
 */
async function admitQueue(
  w: FactoryWatcherContext,
  mode: LaunchMode,
  queue: FactoryRunView[],
  slots: number,
  reads: AdmissionReads,
): Promise<void> {
  let left = slots;
  let rest = queue;
  while (left > 0 && rest.length > 0) {
    const round = await admitRound(w, mode, rest, left, reads);
    const started = await Promise.all(round.launches);
    if (round.full) return;
    rest = round.rest;
    left -= started.filter(Boolean).length;
  }
}

/**
 * One round: ask the decision, act on each verdict as soon as it is given (a
 * run's flow starts before the next run's facts are read), and read the fact
 * it needs next, until the round is decided or the factory is full.
 */
async function admitRound(
  w: FactoryWatcherContext,
  mode: LaunchMode,
  queue: readonly FactoryRunView[],
  slots: number,
  reads: AdmissionReads,
): Promise<{ launches: Promise<boolean>[]; rest: FactoryRunView[]; full: boolean }> {
  const launches: Promise<boolean>[] = [];
  let applied = 0;
  for (;;) {
    const round = planAdmissionRound(reads.pass, queue, slots, reads.facts);
    for (const { run, verdict } of round.verdicts.slice(applied)) {
      applied++;
      const admitted = await applyVerdict(w, mode, run, verdict, reads);
      // Another writer (a Retry, a take-over) took the last slot meanwhile.
      if (admitted === NO_FREE_SLOT) return { launches, rest: [], full: true };
      if (admitted) launches.push(admitted.started);
    }
    if (!round.need) return { launches, rest: round.rest, full: false };
    await readFact(w, reads, round.need);
  }
}

/** Read one fact the decision asked for into the pass's facts. */
async function readFact(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  need: AdmissionNeed,
): Promise<void> {
  const { facts } = reads;
  switch (need.fact) {
    case 'proof-ready':
      facts.proofReady.set(need.flowName, await flowProofReady(reads, need.flowName));
      return;
    case 'issue':
      await readQueuedIssues(w, reads, need.issue);
      return;
    case 'own-branch':
      await ownBranchOf(w, reads);
      return;
    case 'base':
      facts.bases.set(need.run.id, await baseFor(w, reads, need.issue, need.run));
      return;
    case 'blockers':
      facts.blockers.set(need.issue, await readBlockers(w, reads.reader, need.issue));
      return;
    case 'merge-in':
      facts.mergeIn.set(
        mergeInKey(need.run.id, need.branch),
        await mergeIsIn(w, reads, need.run, need.branch),
      );
      return;
  }
}

/** Store what the decision answered for one run; its starting flow when it was admitted. */
async function applyVerdict(
  w: FactoryWatcherContext,
  mode: LaunchMode,
  run: FactoryRunView,
  verdict: QueuedRunVerdict,
  reads: AdmissionReads,
): Promise<Launch | false | typeof NO_FREE_SLOT> {
  const { factory } = reads;
  switch (verdict.kind) {
    case 'skip':
      return false;
    case 'drop':
      await dropClosedIssue(w, factory, run);
      return false;
    case 'wait':
      await waitVerdict(w, factory, run, verdict);
      return false;
    case 'start':
      return startVerdict(w, mode, run, verdict, reads);
  }
}

/** Store why a run waits; a flow with no proof rules blocks the whole factory too. */
async function waitVerdict(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  run: FactoryRunView,
  verdict: Extract<QueuedRunVerdict, { kind: 'wait' }>,
): Promise<void> {
  // The queue shows it on the run too; the next pass clears it once rules exist.
  if (verdict.factoryBlocked) await reportBlocked(w, factory.id, verdict.factoryBlocked);
  await noteWaitReason(w, run, verdict.waitReason);
}

/** Admit a run the decision starts, clearing its wait reason when it had one to clear. */
async function startVerdict(
  w: FactoryWatcherContext,
  mode: LaunchMode,
  run: FactoryRunView,
  verdict: Extract<QueuedRunVerdict, { kind: 'start' }>,
  reads: AdmissionReads,
): Promise<Launch | false | typeof NO_FREE_SLOT> {
  const base = await startBase(w, reads, run, verdict.base);
  if ('wait' in base) {
    await noteWaitReason(w, run, base.wait);
    return false;
  }
  if (verdict.waitReason === null) await noteWaitReason(w, run, null);
  const issue = run.issueNumber === null ? undefined : reads.facts.issues.get(run.issueNumber);
  const open = issue === undefined || issue === 'unreadable' ? null : issue;
  return admitAndStart(w, reads.factory, reads.repo, mode, open, run, verdict.stackedOn, base);
}

/**
 * The base a run the decision starts runs on, once GitHub confirmed it exists
 * (issue #604): no agent starts on a branch that is gone. A run whose stored
 * base went missing and that follows the factory's base (`followsFactoryBase`)
 * moves to the factory's current one; any other waits, `base-missing`, for a
 * person. A branch GitHub could not be read for is not held: a GitHub failure
 * must not stop every run.
 */
async function startBase(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  run: FactoryRunView,
  base: AdmissionBase,
): Promise<AdmissionBase | { wait: FactoryWaitReason }> {
  if (!base.branch || (await branchExists(w, reads, base.branch)) !== false) return base;
  if (base.branch !== run.baseBranch || !followsFactoryBase(run)) {
    return { wait: baseMissing(base.branch) };
  }
  return movedToOwnBranch(w, reads, run, base.branch);
}

/** A queued run off its stored `gone` base, onto the factory's current one; why it waits otherwise. */
async function movedToOwnBranch(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  run: FactoryRunView,
  gone: string,
): Promise<AdmissionBase | { wait: FactoryWaitReason }> {
  const missing = (branch: string) => ({ wait: baseMissing(branch) });
  const own = await ownBranchOf(w, reads);
  if (!own || own === gone) return missing(gone);
  if ((await branchExists(w, reads, own)) === false) return missing(own);
  const moved = await w.runs.replaceBase(run.id, gone, own);
  if (moved.isErr() || !moved.value) return missing(gone);
  log.info('Issue factory moved a queued run off a base branch that no longer exists', {
    namespace: 'factory',
    runId: run.id,
    from: gone,
    to: own,
  });
  return { branch: own, lane: null };
}

const baseMissing = (branch: string): FactoryWaitReason => ({
  kind: 'base-missing',
  blockers: [],
  detail: branch,
});

/** Whether `branch` exists on GitHub, read once per pass; null when it could not be read. */
function branchExists(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  branch: string,
): Promise<boolean | null> {
  const known = reads.existing.get(branch);
  if (known) return known;
  const check = w.deps.github.branchExists;
  const read: Promise<boolean | null> = check
    ? Promise.resolve(check(reads.reader, branch)).then((result) => {
        if (result.isOk()) return result.value;
        log.warn('Issue factory could not check that a base branch exists', {
          namespace: 'factory',
          factoryId: reads.factory.id,
          branch,
          error: result.error.message,
        });
        return null;
      })
    : Promise.resolve(null);
  reads.existing.set(branch, read);
  return read;
}

/** An issue's blockers (null: unreadable; none on a tracker without dependencies). */
async function readBlockers(w: FactoryWatcherContext, reader: FactoryRepoReader, issue: number) {
  const dependencies = w.deps.github.dependencies;
  if (!dependencies) return [];
  const result = await dependencies.blockers(reader, issue);
  return result.isOk() ? result.value : null;
}

/** Whether what `run` merged is in `branch`. */
async function mergeIsIn(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  run: FactoryRunView,
  branch: string,
): Promise<boolean> {
  const sha = run.mergeSha ?? (await readMergeCommit(w, reads, run));
  if (!sha || !w.deps.github.branchContains) return false;
  const key = `${branch}:${sha}`;
  let read = reads.contained.get(key);
  if (!read) {
    read = Promise.resolve(w.deps.github.branchContains(reads.reader, branch, sha)).then(
      (result) => (result.isOk() ? result.value : false),
    );
    reads.contained.set(key, read);
  }
  return read;
}

/** The commit a merged run's pull request made, kept on the run once read. */
async function readMergeCommit(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  run: FactoryRunView,
): Promise<string | null> {
  const number = prNumberOf(run.prUrl);
  if (number === null || !w.deps.github.mergeCommit) return null;
  const sha = await w.deps.github.mergeCommit(reads.reader, number);
  if (sha.isErr() || !sha.value) return null;
  await w.runs.update(run.id, { mergeSha: sha.value });
  return sha.value;
}

/**
 * Whether the flow `name` may merge (`FactoryFlow.proofReady`). A flow that
 * cannot be loaded now is not held back here: its run reports why it failed
 * to load.
 */
async function flowProofReady(reads: AdmissionReads, name: string): Promise<boolean> {
  const flow = await loadFactoryFlow(name, reads.tick.flows);
  return !flow.isOk() || flow.value.proofReady;
}

/** At most this many queued issues are read ahead of the one the decision asks for. */
const QUEUED_ISSUES_BATCH = 50;

/**
 * Read the queued issue `needed` and, with it, the issues behind it in the
 * queue, which the decision asks for next: one request for many, in this tick.
 * One that cannot be read is `unreadable`, and its run stays queued.
 */
async function readQueuedIssues(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  needed: number,
): Promise<void> {
  const { issues } = reads.facts;
  const behind = reads.queue
    .slice(reads.queue.findIndex((run) => run.issueNumber === needed) + 1)
    .flatMap((run) => run.issueNumber ?? [])
    .filter((number) => !issues.has(number));
  const batch = [...new Set([needed, ...behind])].slice(0, QUEUED_ISSUES_BATCH);
  const found = await readIssuesNow(w.deps.github, reads.reader, batch, 'queued issues');
  const unreadable = batch.filter((number) => !found.has(number));
  for (const number of batch) issues.set(number, found.get(number) ?? 'unreadable');
  if (unreadable.length > 0) {
    log.warn('Issue factory could not read queued issues', {
      namespace: 'factory',
      factoryId: reads.factory.id,
      issues: unreadable,
    });
  }
}

/** A queued issue that was closed leaves the queue. */
async function dropClosedIssue(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  run: FactoryRunView,
): Promise<void> {
  await w.runs.cancel(factory.id, run.id);
  log.info('Issue factory dropped a queued issue that was closed', {
    namespace: 'factory',
    runId: run.id,
    issue: run.issueNumber,
  });
}

const lanes = createFactoryLanesRepository();

/**
 * Why `branch` cannot be a lane of `factory` (D12: never adopt the branch
 * another member's factory runs a lane on), or null when it is free.
 */
async function laneBranchTaken(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  branch: string,
): Promise<FactoryWaitReason | null> {
  const taken = await lanes.branchOfAnotherFactory(factory.id, factory.projectId, branch);
  if (taken.isErr()) return laneUnusable(taken.error.message);
  if (!taken.value) return null;
  return laneUnusable(
    `the branch ${branch} is a lane of another member's factory on this project; change this factory's lane prefixes or the lane's name`,
  );
}

/** Make a lane's branch, cut from `baseBranch` (null: the factory's own); whether it was created. */
async function makeLaneBranch(
  w: FactoryWatcherContext,
  reader: FactoryRepoReader,
  branch: string,
  baseBranch: string | null,
): Promise<{ created: boolean } | { wait: FactoryWaitReason }> {
  if (!w.deps.github.ensureBranch) {
    return { wait: laneUnusable('this factory cannot make branches') };
  }
  const made = await w.deps.github.ensureBranch({ ...reader, baseBranch }, branch);
  if (made.isErr()) {
    return { wait: laneUnusable(`the branch ${branch} could not be made: ${made.error.message}`) };
  }
  return { created: made.value === 'created' };
}

/** The branches a send chose for its lane (D13); null for the ones it left to the factory. */
const askedBranches = (asked: NonNullable<FactoryRunRoute['lane']> | undefined) => ({
  baseBranch: asked?.baseBranch ?? null,
  finishBranch: asked?.finishBranch ?? null,
});

/** Create the branch and row for a lane not yet known to `factory`. */
async function ensureLaneForChoice(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reader: FactoryRepoReader,
  issue: FactoryIssue,
  choice: { name: string; branch: string },
  /** The branches the run's send chose for this lane (D13), or undefined: the factory's. */
  asked: NonNullable<FactoryRunRoute['lane']> | undefined,
): Promise<AdmissionBase | { wait: FactoryWaitReason }> {
  const taken = await laneBranchTaken(w, factory, choice.branch);
  if (taken) return { wait: taken };

  // The first issue of the lane: its branch first, so a lane's row means a branch exists.
  // Cut from the branch the send chose; a reader without one cuts from the factory's own.
  const branches = askedBranches(asked);
  const made = await makeLaneBranch(w, reader, choice.branch, branches.baseBranch);
  if ('wait' in made) return made;
  const lane = await lanes.ensure(factory.id, { ...choice, ...branches });
  if (lane.isErr()) return { wait: laneUnusable(lane.error.message) };
  const workflows = await readWorkflowFiles(w.deps.github, reader);
  const ciWarning = laneCiWarning(workflows, lane.value.branch);
  if (ciWarning !== null) await lanes.setCiWarning(lane.value.id, ciWarning);
  log.info('Issue factory lane created', {
    namespace: 'factory',
    factoryId: factory.id,
    lane: lane.value.name,
    branch: lane.value.branch,
    branchCreated: made.created,
    ciWarning: ciWarning ?? undefined,
    issue: issue.number,
  });
  return { branch: lane.value.branch, lane: lane.value.name };
}

/**
 * Where an issue admitted now runs (openspec factory-lanes, D1 and D2): the
 * branch of the lane its label names, made with its row the first time, else
 * the factory's own branch. A run that already has a base (it was admitted
 * before and sent back to the queue) keeps it, whatever its labels say now.
 * `wait`: the label names several lanes, no usable branch, or a branch the
 * factory could not make; the issue stays queued with the reason.
 */
async function baseFor(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
  issue: FactoryIssue,
  run: FactoryRunView,
): Promise<AdmissionBase | { wait: FactoryWaitReason }> {
  const { factory, reader } = reads;
  if (run.baseBranch) return { branch: run.baseBranch, lane: run.lane };
  // The branch the send chose for an issue without a lane (D13), else the factory's.
  const own = run.requestedRoute?.baseBranch ?? (await ownBranchOf(w, reads));
  const labels = issue.labels ?? [];
  // Most issues name no lane: nothing more to read for them.
  if (resolveLane(labels, factory).kind === 'none') return { branch: own, lane: null };

  const repoDefault = await reads.tick.defaultBranchHead();
  const reserved = [
    own,
    repoDefault.isOk() ? repoDefault.value.branch : null,
    // A lane is finished into this branch, so it cannot be the lane's own.
    factory.laneFinishBranch,
    run.requestedRoute?.lane?.baseBranch,
    run.requestedRoute?.lane?.finishBranch,
  ].filter((branch): branch is string => Boolean(branch));
  const choice = resolveLane(labels, factory, reserved);
  if (choice.kind === 'none') return { branch: own, lane: null };
  if (choice.kind === 'ambiguous') {
    return { wait: { kind: 'lane-ambiguous', blockers: [], detail: choice.names.join(', ') } };
  }
  if (choice.kind === 'invalid') {
    return { wait: { kind: 'lane-invalid', blockers: [], detail: choice.message } };
  }

  const known = await lanes.find(factory.id, choice.name);
  if (known.isErr()) return { wait: laneUnusable(known.error.message) };
  // A finished lane's label sends late work to the factory's own branch.
  if (known.value?.state === 'finished') return { branch: own, lane: null };
  if (known.value) return { branch: known.value.branch, lane: known.value.name };

  const asked = run.requestedRoute?.lane;
  return ensureLaneForChoice(
    w,
    factory,
    reader,
    issue,
    choice,
    asked?.name === choice.name ? asked : undefined,
  );
}

const laneUnusable = (detail: string): FactoryWaitReason => ({
  kind: 'lane-invalid',
  blockers: [],
  detail,
});

/**
 * The branch a run admitted now starts from and merges into (change
 * factory-lanes, D2): the factory's "merge into" branch, else the repository's
 * default branch, read once per pass. Recorded on the run, so a later change
 * of the setting does not move it. Null when GitHub cannot be read: the run
 * then follows the factory's setting, as runs did before they recorded a base.
 */
async function ownBranchOf(
  w: FactoryWatcherContext,
  reads: AdmissionReads,
): Promise<string | null> {
  if (reads.facts.ownBranch !== undefined) return reads.facts.ownBranch;
  const base = await w.deps.github.defaultBranch(reads.reader);
  const branch = base.isOk() ? base.value : null;
  reads.facts.ownBranch = branch;
  return branch;
}

/**
 * Take the run out of the queue and start its flow (not awaited: the caller
 * waits for a round of launches together), or `NO_FREE_SLOT`.
 */
async function admitAndStart(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: LaunchMode,
  issue: FactoryIssue | null,
  run: FactoryRunView,
  /** The run it starts on top of instead of waiting for (D10), or null. */
  stackedOn: FactoryStackedOn | null,
  /** Where it runs, as the decision resolved it. */
  base: AdmissionBase,
): Promise<Launch | false | typeof NO_FREE_SLOT> {
  // The capacity check is part of the write: the slots counted at the start of
  // the pass may have been taken during the GitHub reads above.
  const admitted = await w.runs.admit(factory.id, run.id, base);
  if (admitted.isOk() && admitted.value === NO_FREE_SLOT) return NO_FREE_SLOT;
  // Cancelled meanwhile (or another pass took it): not ours to start.
  if (admitted.isErr() || admitted.value !== 'admitted') return false;
  if (stackedOn) await w.runs.update(run.id, { stackedOn });
  const started = startFlow(w, factory, repo, mode, issue, {
    ...run,
    state: 'queued',
    waitReason: null,
    stackedOn,
    baseBranch: base.branch,
    lane: base.lane,
  });
  return { started };
}

/** Store why a queued run waits (or that it no longer does), when that changed. */
async function noteWaitReason(
  w: FactoryWatcherContext,
  run: FactoryRunView,
  reason: FactoryWaitReason | null,
) {
  if (!sameWaitReason(reason, run.waitReason)) await w.runs.setWaitReason(run.id, reason);
}

/**
 * Keep the factory's labelled issues in its queue (automatic mode), so the
 * queue shows every issue that waits for a slot, not only the ones sent from
 * funny (`labelledQueueChanges` decides what joins and leaves).
 */
async function syncLabelledQueue(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
): Promise<void> {
  const waiting = await w.runs.queue(factory.id);
  if (waiting.isErr()) return;
  if (!takesLabelledIssues(factory.mode)) {
    await dropLabelled(w, factory, labelledRunsOutOfAutomaticMode(waiting.value));
    return;
  }
  const issues = await w.deps.github.listReadyIssues({
    repo,
    ownerId: factory.userId,
    projectId: factory.projectId,
    label: factory.label,
  });
  if (issues.isErr()) {
    log.warn('Issue factory could not list issues', {
      namespace: 'factory',
      factoryId: factory.id,
      repo,
      error: issues.error.message,
    });
    await reportBlocked(
      w,
      factory.id,
      `The issues of ${repo} could not be read: ${issues.error.message}`,
    );
    return;
  }
  const changes = labelledQueueChanges({
    waiting: waiting.value,
    listed: issues.value,
    pageSize: READY_ISSUES_PAGE,
  });
  await dropLabelled(w, factory, changes.drop);
  // An automation's permanent issue has no work of its own; its text says so.
  const permanent = await permanentIssueRefusals(factory.projectId);
  const candidates = changes.candidates.filter((number) => !permanent.has(number));
  await queueLabelled(w, factory, issues.value, candidates);
}

/** Queue the candidates whose history lets them run again, in listing order. */
async function queueLabelled(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  issues: FactoryIssue[],
  candidates: readonly number[],
): Promise<void> {
  const fresh: number[] = [];
  const listed = new Map(issues.map((issue) => [issue.number, issue]));
  for (const issueNumber of candidates) {
    if (await isAdmissible(w, factory.id, issueNumber, listed.get(issueNumber))) {
      fresh.push(issueNumber);
    }
  }
  if (fresh.length === 0) return;
  // An issue another writer queued meanwhile is skipped by the one-run-per-issue index.
  const queued = await w.runs.enqueue({
    factoryId: factory.id,
    issueNumbers: fresh,
    issueTitles: new Map(issues.map((issue) => [issue.number, issue.title])),
    flowName: factory.flowName,
    source: 'label',
  });
  if (queued.isErr()) {
    log.error('Issue factory could not queue its labelled issues', {
      namespace: 'factory',
      factoryId: factory.id,
      error: queued.error.message,
    });
  }
}

/** Take waiting labelled runs out of the queue (their label stays as it is). */
async function dropLabelled(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  dropped: LabelledQueueChanges['drop'],
): Promise<void> {
  for (const { run, reason } of dropped) {
    await w.runs.cancel(factory.id, run.id);
    log.info('Issue factory dropped a labelled issue from its queue', {
      namespace: 'factory',
      factoryId: factory.id,
      runId: run.id,
      issue: run.issueNumber,
      reason,
    });
  }
}

/**
 * Whether a person stopped the issue's latest run after GitHub last changed
 * the issue: the label still listed is the one the stop took off (a listing
 * read just before it), not a person asking again. Putting the label back
 * changes the issue after the stop.
 */
function stoppedSinceListed(
  stoppedAt: string | null,
  issue: Pick<FactoryIssue, 'updatedAt'> | undefined,
): boolean {
  if (!stoppedAt) return false;
  if (!issue?.updatedAt) return true;
  return Date.parse(issue.updatedAt) <= Date.parse(stoppedAt);
}

/**
 * A labelled issue may be queued when it has no run open (waiting, in
 * progress or parked for a person), none that merged or ended with no change,
 * and `mayQueueAgain` by its failures. A stopped run keeps it out until the
 * issue changed after the stop (`stoppedSinceListed`). A lookup that fails
 * skips the issue this tick rather than risk a second run.
 */
async function isAdmissible(
  w: FactoryWatcherContext,
  factoryId: string,
  issueNumber: number,
  issue: FactoryIssue | undefined,
): Promise<boolean> {
  const existing = await w.runs.activeByIssue(factoryId, issueNumber);
  if (existing.isErr() || existing.value) return false;
  const settled = await w.runs.settledByEarlierRun(factoryId, issueNumber);
  if (settled.isErr() || settled.value) return false;
  const stopped = await w.runs.lastStoppedAt(factoryId, issueNumber);
  if (stopped.isErr() || stoppedSinceListed(stopped.value, issue)) return false;
  const failures = await w.runs.failedCount(factoryId, issueNumber);
  return failures.isOk() && mayQueueAgain(failures.value);
}

/** Start an admitted run's flow; whether its first agent started. */
async function startFlow(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: LaunchMode,
  issue: FactoryIssue | null,
  run: FactoryRunView,
): Promise<boolean> {
  if (w.stopped) return false;
  // Wait for the first agent to be recorded so a launch that fails frees its
  // slot this tick, but not longer than ADMIT_WAIT_MS: a flow that does not
  // start with an agent (or a slow sandbox) must not hold the tick.
  const timer = new AbortController();
  const started = await Promise.race([
    w.flows.start({ factory, repo, mode, issue, run }),
    interruptibleSleep(ADMIT_WAIT_MS, timer.signal).then(
      () => 'started' as const,
      () => 'started' as const,
    ),
  ]).finally(() => timer.abort());
  log.info('Issue factory run admitted', {
    namespace: 'factory',
    factoryId: factory.id,
    runId: run.id,
    issue: issue?.number ?? null,
    source: run.source,
    mode,
    started,
  });
  return started === 'started';
}
