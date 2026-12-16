/**
 * What may hold a queued run back besides its blockers, or let it start on top
 * of one: stacking on a blocker in flight (openspec factory-integration D10),
 * likely paths that overlap a run in progress (factory-agent-roles D5), and
 * whether a run handed its issue's work to other issues. Pure.
 *
 * @domain subdomain: Issue Factory
 * @domain type: domain-service
 * @domain layer: domain
 */

import type { FactoryStackedOn, FactoryWaitReason } from '@funny/shared/contracts/factory';
import { contractOf } from '@funny/shared/contracts/factory';

import { allAwaitApproval, busyPathsOf, overlappingIssues } from '../roles/index.js';
import { factoryRunBranch, type FactoryRunState, type FactoryRunView } from '../runs/index.js';
import type { WatchedFactory } from '../settings/index.js';

/**
 * A run that ended handing its issue's work to other issues: triage split it
 * (`splitInto`) or found it tracked by existing issues (`existing`).
 */
export function delegatedWork(run: Pick<FactoryRunView, 'state' | 'triage'>): boolean {
  if (run.state !== 'done') return false;
  return (run.triage?.splitInto?.length ?? 0) > 0 || (run.triage?.existing?.length ?? 0) > 0;
}

/**
 * The run an issue stacks on instead of waiting (openspec factory-integration
 * D10): only with `dependencies: stack`, only when what holds it is one
 * blocker of this repository whose run is in flight with a pull request (its
 * branch exists to build on). Anything else waits as before.
 */
export function stackTarget(
  factory: Pick<WatchedFactory, 'dependencies'>,
  ctx: { runs: ReadonlyArray<Pick<FactoryRunView, 'id' | 'issueNumber' | 'state' | 'prUrl'>> },
  reason: FactoryWaitReason | null,
): FactoryStackedOn | null {
  if (factory.dependencies !== 'stack' || !reason) return null;
  const stackable =
    reason.kind === 'blocker-in-progress' || reason.kind === 'blocker-waiting-merge';
  if (!stackable) return null;
  const target = soleStackableRun(ctx.runs, reason);
  return target ? stackedOnRun(target) : null;
}

/**
 * The latest run of the one issue `reason` names, when its pull request is
 * open and still worked on (its branch exists to build on); null otherwise.
 */
function soleStackableRun<R extends Pick<FactoryRunView, 'issueNumber' | 'state' | 'prUrl'>>(
  runs: ReadonlyArray<R>,
  reason: FactoryWaitReason,
): { run: R; issueNumber: number } | null {
  if (reason.blockers.length !== 1) return null;
  const issueNumber = reason.blockers[0]!;
  // `runs` is newest first: the issue's latest run.
  const run = runs.find((one) => one.issueNumber === issueNumber);
  return run?.prUrl && STACKABLE_STATES.has(run.state) ? { run, issueNumber } : null;
}

const stackedOnRun = (target: {
  run: Pick<FactoryRunView, 'id' | 'issueNumber'>;
  issueNumber: number;
}): FactoryStackedOn => ({
  runId: target.run.id,
  issueNumber: target.issueNumber,
  branch: factoryRunBranch(target.run),
  retargeted: false,
});

/** Whether a run waits for its blockers or stacks: what its send chose, else the factory's setting. */
export function dependenciesOf(
  factory: Pick<WatchedFactory, 'dependencies'>,
  run: Pick<FactoryRunView, 'requestedRoute'>,
): Pick<WatchedFactory, 'dependencies'> {
  return { dependencies: run.requestedRoute?.dependencies ?? factory.dependencies };
}

/** A blocker's run a later issue may stack on: its pull request is open and still worked on. */
const STACKABLE_STATES: ReadonlySet<FactoryRunState> = new Set([
  'pr_open',
  'waiting_ci',
  'fixing',
  'reviewing',
  'merging',
  'waiting_human',
]);

/**
 * Why a queued run that already has a contract still waits: its likely paths
 * overlap a run in progress (change factory-agent-roles, D5). It starts, with
 * that contract, once the other run is no longer working on those files.
 */
export function pathsHeld(
  ctx: {
    runs: Parameters<typeof busyPathsOf>[0];
    approvalHold?: { now: number } | null;
    factory?: { overlapIgnoredPaths?: readonly string[] };
    /** The run stacks (`dependencies: stack`): parked open pull requests hold their paths (D2). */
    openPullRequests?: boolean;
  },
  run: Pick<FactoryRunView, 'id' | 'triage'> & Partial<Pick<FactoryRunView, 'prUrl'>>,
  stackedOn: Pick<FactoryStackedOn, 'runId'> | null,
): FactoryWaitReason | null {
  // A run with a pull request has no implementer to start: making it wait only
  // lets later runs merge first (openspec factory-merge-fewer-bounces, D5).
  if (run.prUrl) return null;
  const paths = contractOf(run)?.likelyPaths ?? [];
  if (paths.length === 0) return null;
  const busy = busyPathsOf(
    ctx.runs,
    run.id,
    stackedOn?.runId ?? null,
    ctx.approvalHold ?? null,
    ctx.openPullRequests ?? false,
  );
  const blockers = overlappingIssues(paths, busy, ctx.factory?.overlapIgnoredPaths ?? []);
  if (blockers.length === 0) return null;
  // Every run it waits for is parked for a member: say whom to ask (D6).
  const kind = allAwaitApproval(blockers, busy) ? 'paths-awaiting-approval' : 'paths-overlap';
  return { kind, blockers };
}

/**
 * How deep a stack may get through path overlaps (openspec
 * factory-stack-on-path-overlap D3): a run may stack on a run that is itself
 * stacked on one more, not deeper, so one unverified pull request does not
 * carry a long chain.
 */
const MAX_OVERLAP_STACK_DEPTH = 2;

type StackLink = Pick<FactoryRunView, 'id' | 'stackedOn'>;

/**
 * How many unmerged runs `run` is stacked on, following `stackedOn` until a
 * run that is not stacked or was retargeted. A link to a run that is not in
 * `runs`, or a cycle, counts as infinitely deep.
 */
function stackDepth(run: StackLink, runs: ReadonlyArray<StackLink>): number {
  const seen = new Set<string>([run.id]);
  let depth = 0;
  let current: StackLink | undefined = run;
  while (current?.stackedOn && !current.stackedOn.retargeted) {
    const nextId: string = current.stackedOn.runId;
    if (seen.has(nextId)) return Number.POSITIVE_INFINITY;
    seen.add(nextId);
    depth++;
    current = runs.find((one) => one.id === nextId);
    if (!current) return Number.POSITIVE_INFINITY;
  }
  return depth;
}

/**
 * The run a queued run stacks on when only a path overlap holds it (openspec
 * factory-stack-on-path-overlap D3): with `dependencies: stack`, when it
 * overlaps exactly one issue whose latest run has an open pull request still
 * worked on, on the same base branch, and stacking on it keeps the stack at
 * most `MAX_OVERLAP_STACK_DEPTH` deep. Anything else waits as before; a run
 * parked for a high-risk approval (`paths-awaiting-approval`) is never built on.
 */
export function overlapStackTarget(
  factory: Pick<WatchedFactory, 'dependencies'>,
  ctx: {
    runs: ReadonlyArray<
      Pick<FactoryRunView, 'id' | 'issueNumber' | 'state' | 'prUrl' | 'baseBranch' | 'stackedOn'>
    >;
  },
  reason: FactoryWaitReason | null,
  /** The candidate's base, and the branch a run that recorded none ran on. */
  base: { branch: string | null; own: string | null },
): FactoryStackedOn | null {
  if (factory.dependencies !== 'stack' || reason?.kind !== 'paths-overlap') return null;
  const target = soleStackableRun(ctx.runs, reason);
  if (!target) return null;
  // A lane's run never stacks on a run of another branch.
  if ((target.run.baseBranch ?? base.own) !== base.branch) return null;
  if (stackDepth(target.run, ctx.runs) + 1 > MAX_OVERLAP_STACK_DEPTH) return null;
  return stackedOnRun(target);
}
