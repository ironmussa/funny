/**
 * Which queued factory run starts, and why each other one waits (openspec
 * factory-admission-decision). Pure: the watcher reads what the decision asks
 * for (`AdmissionNeed`), adds it to the facts and asks again, so it reads only
 * what the decision needs, in the order it needs it.
 *
 * @domain subdomain: Issue Factory
 * @domain type: domain-service
 * @domain layer: domain
 */

import { listCiBlockedCauses, type CiBlockedCause } from '@funny/shared/ci-blocked-cause';
import type { FactoryStackedOn, FactoryWaitReason } from '@funny/shared/contracts/factory';

import type { FactoryIssueDetail } from '../host/index.js';
import type { IssueBlocker } from '../host/index.js';
import { threadsOf, type FactoryRunState, type FactoryRunView } from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';
import {
  delegatedWork,
  dependenciesOf,
  overlapStackTarget,
  pathsHeld,
  stackTarget,
} from './factory-admission-holds.js';
import { unfinishedBlockers, waitReasonFor, type LatestRunState } from './factory-dependencies.js';

/** The branch a run is admitted on, and the lane that branch is of, if any. */
export interface AdmissionBase {
  branch: string | null;
  lane: string | null;
}

/** GitHub limits keep the repository's CI from running, and a parked run shows it (issue #823). */
export interface CiLimitPause {
  causes: readonly CiBlockedCause[];
  /**
   * When the queue goes on whatever the checks say (ISO 8601): the factory
   * could not re-run them, so nobody would see the limit lifted. Absent: it
   * re-runs them, and the pause ends with their verdict.
   */
  until?: string;
}

/** The limits that pause a factory's new work. */
export interface QueueLimits {
  /** The enabler's account usage limit (openspec factory-account-limit-pause). */
  accountLimit: { resetsAt: string | null } | null;
  /** GitHub does not run the repository's CI. */
  ciLimit: CiLimitPause | null;
  /** The enabler's 5-hour account usage reached the factory's threshold (issue #799). */
  usageHold: { resetsAt: string | null } | null;
}

/** The one limit a paused queue names. */
export type QueuePause =
  | { kind: 'account-limit'; resetsAt: string | null }
  | { kind: 'ci-limit'; limit: CiLimitPause }
  | { kind: 'account-usage'; resetsAt: string | null };

/**
 * Which limit pauses the queue, or null: the account's first, since no agent
 * can run at all, and its usage last, which only keeps that from happening.
 */
export function queuePauseOf({ accountLimit, ciLimit, usageHold }: QueueLimits): QueuePause | null {
  if (accountLimit) return { kind: 'account-limit', resetsAt: accountLimit.resetsAt };
  if (ciLimit) return { kind: 'ci-limit', limit: ciLimit };
  return usageHold ? { kind: 'account-usage', resetsAt: usageHold.resetsAt } : null;
}

/** What one pass knows before reading anything: built from the factory's runs. */
export interface AdmissionPass extends QueueLimits {
  factory: Pick<WatchedFactory, 'flowName' | 'dependencies'> &
    Partial<Pick<WatchedFactory, 'overlapIgnoredPaths'>>;
  /** The factory's repository (`owner/name`). */
  repo: string;
  /** Every run of the factory, newest first (their likely paths, the blockers' runs). */
  runs: readonly FactoryRunView[];
  latestRuns: LatestRunState;
  /** Issues whose latest run handed its work to other issues (`delegatedWork`). */
  delegated: ReadonlySet<number>;
  /** Issues waiting in the queue (`requested`). */
  queued: ReadonlySet<number>;
  /** Set when the factory keeps the paths of a run parked for a member's approval. */
  approvalHold: { now: number } | null;
  /** Open sentinel incidents on this repository, keyed by base branch (D6). */
  incidents: ReadonlyMap<string, string>;
}

/** What has been read this pass. A missing key has not been read yet. */
export interface AdmissionFacts {
  /** Whether each flow may merge (`FactoryFlow.proofReady`), by name. */
  proofReady: ReadonlyMap<string, boolean>;
  /** Each queued issue as GitHub has it, or `unreadable`. */
  issues: ReadonlyMap<number, FactoryIssueDetail | 'unreadable'>;
  /** Where each queued run would run, or why its lane keeps it waiting, by run id. */
  bases: ReadonlyMap<string, AdmissionBase | { wait: FactoryWaitReason }>;
  /** The factory's own branch (null: unreadable; undefined: not read yet). */
  ownBranch: string | null | undefined;
  /** Each issue's blockers (null: unreadable). */
  blockers: ReadonlyMap<number, IssueBlocker[] | null>;
  /** Whether what a merged run merged is in a branch, by `mergeInKey`. */
  mergeIn: ReadonlyMap<string, boolean>;
}

/** One fact the decision needs and the watcher reads. */
export type AdmissionNeed =
  | { fact: 'proof-ready'; flowName: string }
  | { fact: 'issue'; issue: number; runId: string }
  | { fact: 'base'; run: FactoryRunView; issue: FactoryIssueDetail }
  | { fact: 'own-branch' }
  | { fact: 'blockers'; issue: number }
  | { fact: 'merge-in'; run: FactoryRunView; branch: string };

/**
 * What happens to one queued run. `waitReason` is what to store on it when it
 * changed (absent: leave the stored one alone).
 */
export type QueuedRunVerdict =
  | {
      kind: 'start';
      base: AdmissionBase;
      /** The run it starts on top of instead of waiting for (D10), or null. */
      stackedOn: FactoryStackedOn | null;
      waitReason?: null;
    }
  | {
      kind: 'wait';
      waitReason: FactoryWaitReason;
      /** Why the whole factory cannot make progress, when this run says so. */
      factoryBlocked?: string;
    }
  /** Its issue is closed: it leaves the queue. */
  | { kind: 'drop' }
  /** Its issue cannot be read now: nothing changes this pass. */
  | { kind: 'skip' };

type Decided<T> = { need: AdmissionNeed } | T;

const needs = <T>(value: Decided<T>): value is { need: AdmissionNeed } =>
  typeof value === 'object' && value !== null && 'need' in value;

/** The key of a `merge-in` fact. */
export const mergeInKey = (runId: string, branch: string): string => `${runId}:${branch}`;

/** What a pass knows from the factory's runs (`all`, newest first), before reading anything. */
export function admissionPass(input: {
  factory: Pick<WatchedFactory, 'flowName' | 'dependencies' | 'holdPathsAwaitingApproval'> &
    Partial<Pick<WatchedFactory, 'overlapIgnoredPaths'>>;
  repo: string;
  runs: readonly FactoryRunView[];
  incidents: ReadonlyMap<string, string>;
  accountLimit?: { resetsAt: string | null } | null;
  ciLimit?: CiLimitPause | null;
  usageHold?: { resetsAt: string | null } | null;
  now: number;
}): AdmissionPass {
  // Newest first: the first run seen for an issue is its latest.
  const latestRuns = new Map<number, FactoryRunState>();
  const delegated = new Set<number>();
  for (const run of input.runs) {
    if (run.issueNumber === null || latestRuns.has(run.issueNumber)) continue;
    latestRuns.set(run.issueNumber, run.state);
    if (delegatedWork(run)) delegated.add(run.issueNumber);
  }
  return {
    factory: input.factory,
    repo: input.repo,
    runs: input.runs,
    latestRuns,
    delegated,
    queued: new Set(
      input.runs.flatMap((run) =>
        run.state === 'requested' && run.issueNumber !== null ? [run.issueNumber] : [],
      ),
    ),
    approvalHold: input.factory.holdPathsAwaitingApproval ? { now: input.now } : null,
    incidents: input.incidents,
    accountLimit: input.accountLimit ?? null,
    ciLimit: input.ciLimit ?? null,
    usageHold: input.usageHold ?? null,
  };
}

/** The factory blocker of a flow that is not proof-ready. */
export const proofNotConfigured = (flowName: string) =>
  `Regression proof not configured: the flow "${flowName}" has no regression_proof rules, so it would never merge. Add rules to .funny/workflows/${flowName}.yaml on the default branch, or set require_regression_proof: false on its merge step.`;

const baseIncident = (branch: string): FactoryWaitReason => ({
  kind: 'base-incident',
  blockers: [],
  detail: branch,
});

const accountWait = (
  kind: 'account-limit' | 'account-usage',
  resetsAt: string | null,
): FactoryWaitReason => ({
  kind,
  blockers: [],
  ...(resetsAt ? { detail: resetsAt } : null),
});

/**
 * Why `run` waits for the limit that pauses the queue, or null. The account's
 * holds every run. GitHub's on CI and the account's usage hold new work only: a
 * run that started before (a retry or an approval put it back in the queue)
 * goes on, since its work is already spent and the parked run itself comes back
 * this way.
 */
export function pauseWaitFor(limits: QueueLimits, run: FactoryRunView): FactoryWaitReason | null {
  const pause = queuePauseOf(limits);
  if (!pause) return null;
  if (pause.kind === 'account-limit') return accountWait(pause.kind, pause.resetsAt);
  if (run.prUrl !== null || threadsOf(run).length > 0) return null;
  if (pause.kind === 'account-usage') return accountWait(pause.kind, pause.resetsAt);
  return { kind: 'ci-limit', blockers: [], detail: listCiBlockedCauses(pause.limit.causes) };
}

/** A queued trigger run (one without an issue): it starts unless its base branch has an incident. */
function decideTriggerRun(
  pass: AdmissionPass,
  run: FactoryRunView,
  facts: AdmissionFacts,
): Decided<QueuedRunVerdict> {
  let branch = run.baseBranch;
  if (!branch) {
    if (facts.ownBranch === undefined) return { need: { fact: 'own-branch' } };
    branch = facts.ownBranch;
  }
  if (branch && pass.incidents.has(branch)) {
    return { kind: 'wait', waitReason: baseIncident(branch) };
  }
  return { kind: 'start', base: { branch, lane: run.lane }, stackedOn: null };
}

/** Where the candidate runs, and the branch its factory's own runs ran on before runs recorded one. */
interface CandidateBase {
  branch: string | null;
  own: string | null;
}

/**
 * Whether one blocker's work is on another branch than the candidate's and
 * not in the candidate's base yet (openspec factory-lanes, D5). A blocker's
 * run that has not merged counts by its branch alone; one that merged counts
 * until what it merged is in the candidate's base.
 */
function blockerElsewhere(
  pass: AdmissionPass,
  blocker: IssueBlocker,
  base: CandidateBase & { branch: string },
  facts: AdmissionFacts,
): Decided<boolean> {
  if (blocker.repo !== pass.repo) return false;
  // `runs` is newest first: the blocker's latest run.
  const run = pass.runs.find((one) => one.issueNumber === blocker.number);
  // A run from before runs recorded a base ran on the factory's own branch.
  const ranOn = run ? (run.baseBranch ?? base.own) : null;
  if (!run || !ranOn || ranOn === base.branch) return false;
  if (run.state !== 'merged') return true;
  const contained = facts.mergeIn.get(mergeInKey(run.id, base.branch));
  if (contained === undefined) return { need: { fact: 'merge-in', run, branch: base.branch } };
  return !contained;
}

/** The blockers whose work is on another branch and not in the candidate's base yet. */
function blockersOnOtherBranch(
  pass: AdmissionPass,
  blockers: readonly IssueBlocker[],
  base: CandidateBase,
  facts: AdmissionFacts,
): Decided<Set<number>> {
  const elsewhere = new Set<number>();
  const branch = base.branch;
  if (!branch) return elsewhere;
  for (const blocker of blockers) {
    const away = blockerElsewhere(pass, blocker, { ...base, branch }, facts);
    if (needs(away)) return away;
    if (away) elsewhere.add(blocker.number);
  }
  return elsewhere;
}

/**
 * The unfinished same-repository blocker edges from `issue` through the
 * issues waiting in the queue, each issue's blockers read once: what the
 * cycle check walks.
 */
function queueGraphOf(
  pass: AdmissionPass,
  issue: number,
  otherBranch: ReadonlySet<number>,
  facts: AdmissionFacts,
): Decided<Map<number, number[]>> {
  const graph = new Map<number, number[]>();
  const pending = [issue];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (graph.has(next)) continue;
    if (!facts.blockers.has(next)) return { need: { fact: 'blockers', issue: next } };
    const own = facts.blockers.get(next) ?? null;
    const away = next === issue ? otherBranch : undefined;
    const edges = own ? unfinishedBlockers(pass.repo, own, pass.latestRuns, away).sameRepo : [];
    graph.set(next, edges);
    pending.push(...edges.filter((n) => pass.queued.has(n) && !graph.has(n)));
  }
  return graph;
}

/** Why `issue` must wait for its blockers, or null when it may start. */
function blockedReason(
  pass: AdmissionPass,
  issue: number,
  base: CandidateBase,
  facts: AdmissionFacts,
): Decided<FactoryWaitReason | null> {
  if (!facts.blockers.has(issue)) return { need: { fact: 'blockers', issue } };
  const blockers = facts.blockers.get(issue) ?? null;
  const otherBranch = blockersOnOtherBranch(pass, blockers ?? [], base, facts);
  if (needs(otherBranch)) return otherBranch;
  const graph = queueGraphOf(pass, issue, otherBranch, facts);
  if (needs(graph)) return graph;
  return waitReasonFor({
    repo: pass.repo,
    issue,
    blockers,
    latestRuns: pass.latestRuns,
    delegated: pass.delegated,
    queueGraph: graph,
    otherBranch,
  });
}

/** One step of the decision: the fact it needs, the verdict that ends it, or what the next step uses. */
type Step<T> = { need: AdmissionNeed } | { verdict: QueuedRunVerdict } | { next: T };

const ended = (step: { need: AdmissionNeed } | { verdict: QueuedRunVerdict }) =>
  'need' in step ? step : step.verdict;

/** Its flow must be proof-ready: one with no proof rules could never merge. */
function proofStep(pass: AdmissionPass, run: FactoryRunView, facts: AdmissionFacts): Step<null> {
  const flowName = run.flowName ?? pass.factory.flowName;
  const ready = facts.proofReady.get(flowName);
  if (ready === undefined) return { need: { fact: 'proof-ready', flowName } };
  if (ready) return { next: null };
  return {
    verdict: {
      kind: 'wait',
      waitReason: { kind: 'proof-not-configured', blockers: [] },
      factoryBlocked: proofNotConfigured(flowName),
    },
  };
}

/** Its issue, open: one closed since it was sent leaves the queue even while something blocks it. */
function issueStep(
  run: FactoryRunView & { issueNumber: number },
  facts: AdmissionFacts,
): Step<FactoryIssueDetail> {
  const issue = facts.issues.get(run.issueNumber);
  if (issue === undefined) {
    return { need: { fact: 'issue', issue: run.issueNumber, runId: run.id } };
  }
  if (issue === 'unreadable') return { verdict: { kind: 'skip' } };
  if (issue.state === 'closed') return { verdict: { kind: 'drop' } };
  return { next: issue };
}

/**
 * Where it runs, before anything else holds it: a label that names no usable
 * lane is for a person to fix, whatever its blockers are; a sentinel incident
 * on its base branch holds only runs targeting it (D6). Only a lane's issue
 * can be blocked from another branch by an older run, so only it needs the
 * factory's own branch.
 */
function baseStep(
  pass: AdmissionPass,
  run: FactoryRunView,
  issue: FactoryIssueDetail,
  facts: AdmissionFacts,
): Step<{ base: AdmissionBase; own: string | null }> {
  const base = facts.bases.get(run.id);
  if (base === undefined) return { need: { fact: 'base', run, issue } };
  if ('wait' in base) return { verdict: { kind: 'wait', waitReason: base.wait } };
  if (base.branch && pass.incidents.has(base.branch)) {
    return { verdict: { kind: 'wait', waitReason: baseIncident(base.branch) } };
  }
  if (!base.lane) return { next: { base, own: base.branch } };
  if (facts.ownBranch === undefined) return { need: { fact: 'own-branch' } };
  return { next: { base, own: facts.ownBranch } };
}

/**
 * Its blockers finished (or one to stack on), and its likely paths free, or
 * held by the one run it may stack on (openspec factory-stack-on-path-overlap).
 */
function holdStep(
  pass: AdmissionPass,
  run: FactoryRunView,
  issue: number,
  where: { base: AdmissionBase; own: string | null },
  facts: AdmissionFacts,
): Decided<QueuedRunVerdict> {
  const { base, own } = where;
  const blocked = blockedReason(pass, issue, { branch: base.branch, own }, facts);
  if (needs(blocked)) return blocked;
  const dependencies = dependenciesOf(pass.factory, run);
  const stackedOn = stackTarget(dependencies, pass, blocked);
  if (!stackedOn && blocked) return { kind: 'wait', waitReason: blocked };
  const stacks = dependencies.dependencies === 'stack';
  const held = pathsHeld({ ...pass, openPullRequests: stacks }, run, stackedOn);
  if (!held) return { kind: 'start', base, stackedOn, waitReason: null };
  // Only a path overlap holds it: stack on the one run it overlaps, if it may (#661).
  const onOverlap = stackedOn
    ? null
    : overlapStackTarget(dependencies, pass, held, {
        branch: base.branch,
        own,
      });
  if (onOverlap) return { kind: 'start', base, stackedOn: onOverlap, waitReason: null };
  return { kind: 'wait', waitReason: held };
}

/**
 * What happens to one queued run, or the fact needed to say. In order: no
 * limit pauses new work (the account's, then GitHub's on CI, then the account's
 * usage), its flow must be proof-ready, its issue open, its lane usable, its
 * base branch free of incidents, its blockers finished (or one to stack on),
 * and its likely paths free.
 */
export function decideQueuedRun(
  pass: AdmissionPass,
  run: FactoryRunView,
  facts: AdmissionFacts,
): Decided<QueuedRunVerdict> {
  const { issueNumber } = run;
  // Nothing else is read for a run a limit holds.
  const paused = pauseWaitFor(pass, run);
  if (paused) return { kind: 'wait', waitReason: paused };
  if (issueNumber === null) return decideTriggerRun(pass, run, facts);
  const proof = proofStep(pass, run, facts);
  if (!('next' in proof)) return ended(proof);
  const issue = issueStep({ ...run, issueNumber }, facts);
  if (!('next' in issue)) return ended(issue);
  const where = baseStep(pass, run, issue.next, facts);
  if (!('next' in where)) return ended(where);
  return holdStep(pass, run, issue.next.number, where.next, facts);
}

/**
 * A round's plan: the verdict of each run it looked at, in queue order, the
 * runs it did not reach, and the fact it needs to go on (absent: the round is
 * decided). The verdicts already given do not change when more facts come in,
 * so the watcher can act on each as soon as it appears.
 */
export interface AdmissionRound {
  verdicts: Array<{ run: FactoryRunView; verdict: QueuedRunVerdict }>;
  rest: FactoryRunView[];
  need?: AdmissionNeed;
}

/**
 * One round of admission: walk the queue in order, deciding each run, until
 * `slots` runs start or the queue ends. A run that waits, is dropped or is
 * skipped does not take a slot, so it does not hold up the ones behind it.
 */
export function planAdmissionRound(
  pass: AdmissionPass,
  queue: readonly FactoryRunView[],
  slots: number,
  facts: AdmissionFacts,
): AdmissionRound {
  const verdicts: AdmissionRound['verdicts'] = [];
  let starts = 0;
  let next = 0;
  while (starts < slots && next < queue.length) {
    const run = queue[next]!;
    const verdict = decideQueuedRun(pass, run, facts);
    if (needs(verdict)) return { verdicts, rest: queue.slice(next), need: verdict.need };
    next++;
    verdicts.push({ run, verdict });
    if (verdict.kind === 'start') starts++;
  }
  return { verdicts, rest: queue.slice(next) };
}
