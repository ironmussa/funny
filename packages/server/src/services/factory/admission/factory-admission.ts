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

import type { IssueBlocker } from '@funny/core/github-app';
import type { FactoryStackedOn, FactoryWaitReason } from '@funny/shared/contracts/factory';

import type { FactoryIssueDetail } from '../github/index.js';
import type { FactoryRunState, FactoryRunView } from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';
import {
  delegatedWork,
  dependenciesOf,
  pathsHeld,
  stackTarget,
} from './factory-admission-holds.js';
import { unfinishedBlockers, waitReasonFor, type LatestRunState } from './factory-dependencies.js';

/** The branch a run is admitted on, and the lane that branch is of, if any. */
export interface AdmissionBase {
  branch: string | null;
  lane: string | null;
}

/** What one pass knows before reading anything: built from the factory's runs. */
export interface AdmissionPass {
  factory: Pick<WatchedFactory, 'flowName' | 'dependencies'>;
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

/** No facts read yet. */
export const NO_ADMISSION_FACTS: AdmissionFacts = {
  proofReady: new Map(),
  issues: new Map(),
  bases: new Map(),
  ownBranch: undefined,
  blockers: new Map(),
  mergeIn: new Map(),
};

/** What a pass knows from the factory's runs (`all`, newest first), before reading anything. */
export function admissionPass(input: {
  factory: Pick<WatchedFactory, 'flowName' | 'dependencies' | 'holdPathsAwaitingApproval'>;
  repo: string;
  runs: readonly FactoryRunView[];
  incidents: ReadonlyMap<string, string>;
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

/**
 * The blockers whose work is on another branch than the candidate's and not in
 * the candidate's base yet (openspec factory-lanes, D5). A blocker's run that
 * has not merged counts by its branch alone; one that merged counts until what
 * it merged is in the candidate's base.
 */
function blockersOnOtherBranch(
  pass: AdmissionPass,
  blockers: readonly IssueBlocker[],
  base: { branch: string | null; own: string | null },
  facts: AdmissionFacts,
): Decided<Set<number>> {
  const elsewhere = new Set<number>();
  if (!base.branch) return elsewhere;
  for (const blocker of blockers) {
    if (blocker.repo !== pass.repo) continue;
    // `runs` is newest first: the blocker's latest run.
    const run = pass.runs.find((one) => one.issueNumber === blocker.number);
    // A run from before runs recorded a base ran on the factory's own branch.
    const ranOn = run ? (run.baseBranch ?? base.own) : null;
    if (!run || !ranOn || ranOn === base.branch) continue;
    if (run.state !== 'merged') {
      elsewhere.add(blocker.number);
      continue;
    }
    const contained = facts.mergeIn.get(mergeInKey(run.id, base.branch));
    if (contained === undefined) {
      return { need: { fact: 'merge-in', run, branch: base.branch } };
    }
    if (!contained) elsewhere.add(blocker.number);
  }
  return elsewhere;
}

/**
 * Why `issue` must wait for its blockers, or null when it may start. The cycle
 * check follows the unfinished blockers that are themselves waiting in the
 * queue.
 */
function blockedReason(
  pass: AdmissionPass,
  issue: number,
  base: { branch: string | null; own: string | null },
  facts: AdmissionFacts,
): Decided<FactoryWaitReason | null> {
  if (!facts.blockers.has(issue)) return { need: { fact: 'blockers', issue } };
  const blockers = facts.blockers.get(issue) ?? null;
  const otherBranch = blockersOnOtherBranch(pass, blockers ?? [], base, facts);
  if (needs(otherBranch)) return otherBranch;
  const graph = new Map<number, number[]>();
  const pending = [issue];
  while (pending.length > 0) {
    const next = pending.pop()!;
    if (graph.has(next)) continue;
    if (!facts.blockers.has(next)) return { need: { fact: 'blockers', issue: next } };
    const own = facts.blockers.get(next) ?? null;
    const edges = own
      ? unfinishedBlockers(
          pass.repo,
          own,
          pass.latestRuns,
          next === issue ? otherBranch : undefined,
        ).sameRepo
      : [];
    graph.set(next, edges);
    pending.push(...edges.filter((n) => pass.queued.has(n) && !graph.has(n)));
  }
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

/**
 * What happens to one queued run, or the fact needed to say. In order: its
 * flow must be proof-ready, its issue open, its lane usable, its base branch
 * free of incidents, its blockers finished (or one to stack on), and its
 * likely paths free.
 */
export function decideQueuedRun(
  pass: AdmissionPass,
  run: FactoryRunView,
  facts: AdmissionFacts,
): Decided<QueuedRunVerdict> {
  if (run.issueNumber === null) return decideTriggerRun(pass, run, facts);

  const flowName = run.flowName ?? pass.factory.flowName;
  const ready = facts.proofReady.get(flowName);
  if (ready === undefined) return { need: { fact: 'proof-ready', flowName } };
  if (!ready) {
    return {
      kind: 'wait',
      waitReason: { kind: 'proof-not-configured', blockers: [] },
      factoryBlocked: proofNotConfigured(flowName),
    };
  }

  // The issue first: one closed since it was sent leaves the queue even while
  // something still blocks it.
  const issue = facts.issues.get(run.issueNumber);
  if (issue === undefined) {
    return { need: { fact: 'issue', issue: run.issueNumber, runId: run.id } };
  }
  if (issue === 'unreadable') return { kind: 'skip' };
  if (issue.state === 'closed') return { kind: 'drop' };

  // Where it runs, before anything else holds it: a label that names no usable
  // lane is for a person to fix, whatever its blockers are.
  const base = facts.bases.get(run.id);
  if (base === undefined) return { need: { fact: 'base', run, issue } };
  if ('wait' in base) return { kind: 'wait', waitReason: base.wait };
  // A sentinel incident on this base branch holds only runs targeting it (D6).
  if (base.branch && pass.incidents.has(base.branch)) {
    return { kind: 'wait', waitReason: baseIncident(base.branch) };
  }

  // Only a lane's issue can be blocked from another branch by an older run.
  let own = base.branch;
  if (base.lane) {
    if (facts.ownBranch === undefined) return { need: { fact: 'own-branch' } };
    own = facts.ownBranch;
  }
  const blocked = blockedReason(pass, issue.number, { branch: base.branch, own }, facts);
  if (needs(blocked)) return blocked;
  const stackedOn = stackTarget(dependenciesOf(pass.factory, run), pass, blocked);
  const reason = (stackedOn ? null : blocked) ?? pathsHeld(pass, run, stackedOn);
  if (reason) return { kind: 'wait', waitReason: reason };
  return { kind: 'start', base, stackedOn, waitReason: null };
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
