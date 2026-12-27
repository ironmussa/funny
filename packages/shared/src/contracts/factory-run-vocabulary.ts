/**
 * What a factory run's state means, why it stopped or waits, and which
 * controls it offers now (openspec factory-run-vocabulary). The server, the
 * client and the agent's factory tools read these instead of keeping their
 * own sets of states and their own reason strings. Browser-safe.
 */

import {
  CI_BLOCKED_REASON,
  ciBlockedCausesIn,
  ciBlockedCommitIn,
  type CiBlockedCause,
} from '../ci-blocked-cause.js';

// ── States ──────────────────────────────────────────────────────────────────

export type FactoryRunState =
  /** Sent to the factory and waiting in its queue; holds no concurrency slot. */
  | 'requested'
  | 'queued'
  /** A read-only agent decides whether the issue can be worked unattended. */
  | 'triaging'
  /** Triage asked questions on the issue: parked, no slot, until the issue changes. */
  | 'needs_info'
  /**
   * Triage found open product decisions (openspec factory-spec-stage): parked,
   * no slot, while a spec writer and the team settle them, until a member
   * approves the spec.
   */
  | 'needs_spec'
  /**
   * Before its implement agent, the run's worktree is prepared (queued setup
   * on the runner) with the agent held back (openspec worktree-setup-queue).
   * A flow drives it, but it holds no `max_concurrent` slot; it takes one
   * when its worktree is ready, then moves to `working`.
   */
  | 'preparing'
  | 'working'
  | 'pr_open'
  | 'waiting_ci'
  | 'fixing'
  /** The reviewer judges the pull request's head commit. */
  | 'reviewing'
  /** In the merge step: waiting for the repository's merge slot, or merging. */
  | 'merging'
  | 'waiting_human'
  | 'merged'
  /**
   * Ended without a commit or a pull request because the agent found nothing
   * to change (and left no unsaved work behind). Not a failure: the issue goes
   * back to a person to close or reword. Retry starts a new agent.
   */
  | 'no_change'
  /**
   * A run without an issue whose flow finished without a pull request to
   * follow (change flow-triggers): a scheduled audit that ran and reported.
   */
  | 'done'
  | 'failed'
  | 'stopped'
  /**
   * A member put the run on hold: it cannot go on until something outside it
   * changes (an upstream bug, a decision). No flow, no slot, not waiting for a
   * person, and its issue is not taken again. Releasing it sends it back to
   * the queue to be triaged again.
   */
  | 'on_hold';

/**
 * Where a run is in its life:
 * - `waiting`: in the factory's queue, no flow, no slot;
 * - `in-flight`: a flow drives it and it holds a slot;
 * - `parked`: its flow stopped for a person, no slot, it still holds its issue;
 * - `held`: a member put it on hold, no flow, no slot, it holds its issue;
 * - `ended`: it moves no more by itself.
 */
export type FactoryRunPhase = 'waiting' | 'in-flight' | 'parked' | 'held' | 'ended';

export interface FactoryRunStateInfo {
  phase: FactoryRunPhase;
  /** It holds one of the factory's `max_concurrent` slots. */
  slot: boolean;
  /** Ended, and nobody needs to look at it (ended without a failure). */
  settled: boolean;
}

/** The one table of what each state means. A state without a row does not compile. */
export const FACTORY_RUN_STATES = {
  requested: { phase: 'waiting', slot: false, settled: false },
  queued: { phase: 'in-flight', slot: true, settled: false },
  triaging: { phase: 'in-flight', slot: true, settled: false },
  needs_info: { phase: 'parked', slot: false, settled: false },
  needs_spec: { phase: 'parked', slot: false, settled: false },
  preparing: { phase: 'in-flight', slot: false, settled: false },
  working: { phase: 'in-flight', slot: true, settled: false },
  pr_open: { phase: 'in-flight', slot: true, settled: false },
  waiting_ci: { phase: 'in-flight', slot: true, settled: false },
  fixing: { phase: 'in-flight', slot: true, settled: false },
  reviewing: { phase: 'in-flight', slot: true, settled: false },
  merging: { phase: 'in-flight', slot: true, settled: false },
  waiting_human: { phase: 'parked', slot: false, settled: false },
  merged: { phase: 'ended', slot: false, settled: true },
  no_change: { phase: 'ended', slot: false, settled: true },
  done: { phase: 'ended', slot: false, settled: true },
  failed: { phase: 'ended', slot: false, settled: false },
  stopped: { phase: 'ended', slot: false, settled: true },
  on_hold: { phase: 'held', slot: false, settled: false },
} as const satisfies Record<FactoryRunState, FactoryRunStateInfo>;

type StateTable = typeof FACTORY_RUN_STATES;

/** The states of one phase, in the table's order. */
type StatesIn<P extends FactoryRunPhase> = {
  [S in keyof StateTable]: StateTable[S]['phase'] extends P ? S : never;
}[keyof StateTable];

// SAFETY: FACTORY_RUN_STATES is a literal object whose keys are exactly the FactoryRunState values (`satisfies Record<FactoryRunState, …>`).
const ALL_STATES = Object.keys(FACTORY_RUN_STATES) as FactoryRunState[];

function statesIn<P extends FactoryRunPhase>(phase: P): readonly StatesIn<P>[] {
  return ALL_STATES.filter(
    (state): state is StatesIn<P> => FACTORY_RUN_STATES[state].phase === phase,
  );
}

/** Every state, in the table's order. */
export const FACTORY_RUN_STATE_LIST: readonly FactoryRunState[] = ALL_STATES;
/** The states that hold one of the factory's `max_concurrent` slots. */
export const FACTORY_RUN_SLOT_STATES: readonly FactoryRunState[] = ALL_STATES.filter(
  (state) => FACTORY_RUN_STATES[state].slot,
);
/** A sent issue waiting in the factory's queue. */
export const FACTORY_RUN_WAITING_STATES = statesIn('waiting');
/** A flow drives the run, and it holds a concurrency slot. */
export const FACTORY_RUN_IN_FLIGHT_STATES = statesIn('in-flight');
/** Its flow stopped for a person: no slot, it still holds its issue. */
export const FACTORY_RUN_PARKED_STATES = statesIn('parked');
/** A member put it on hold. */
export const FACTORY_RUN_HELD_STATES = statesIn('held');
/** It moves no more by itself. */
export const FACTORY_RUN_ENDED_STATES = statesIn('ended');
/** Ended without a failure: nobody needs to look at it. */
export const FACTORY_RUN_SETTLED_STATES: readonly FactoryRunState[] = ALL_STATES.filter(
  (state) => FACTORY_RUN_STATES[state].settled,
);

export const factoryRunPhase = (state: FactoryRunState): FactoryRunPhase =>
  FACTORY_RUN_STATES[state].phase;

/** It moves no more by itself (the server's terminal states). */
export const isFactoryRunEnded = (state: FactoryRunState): boolean =>
  factoryRunPhase(state) === 'ended';

/** Ended without a failure: what the board's Active filter hides. */
export const isFactoryRunSettled = (state: FactoryRunState): boolean =>
  FACTORY_RUN_STATES[state].settled;

/** Nothing runs and nothing will by itself: ended, or on hold. */
export const factoryRunRunsNothing = (state: FactoryRunState): boolean => {
  const phase = factoryRunPhase(state);
  return phase === 'ended' || phase === 'held';
};

/** A flow is moving it through a step. */
export const isFactoryRunInFlight = (state: FactoryRunState): boolean =>
  factoryRunPhase(state) === 'in-flight';

/**
 * The states a member may put on hold: the ones where the run waits for a
 * person or ended without merging. A run in flight is stopped first.
 */
export const FACTORY_RUN_HOLDABLE_STATES = [
  'needs_info',
  'needs_spec',
  'waiting_human',
  'failed',
  'no_change',
  'stopped',
] as const satisfies readonly FactoryRunState[];

/** Whether a member may put a run in this state on hold. */
export function canHoldFactoryRun(state: FactoryRunState): boolean {
  return FACTORY_RUN_HOLDABLE_STATES.some((one) => one === state);
}

/**
 * The ended states a member may mark as done: `no_change` (they agree there is
 * nothing to change) and `stopped` (nothing more is needed, e.g. its issue was
 * closed as a duplicate). Anything else still has work or a failure to look at.
 */
export const FACTORY_RUN_MARK_DONE_STATES = [
  'no_change',
  'stopped',
] as const satisfies readonly FactoryRunState[];

/** Whether a member may mark a run in this state as done. */
export function canMarkFactoryRunDone(state: FactoryRunState): boolean {
  return FACTORY_RUN_MARK_DONE_STATES.some((one) => one === state);
}

/** How a run ends without merging: what a thread must not show as done. */
export const FACTORY_RUN_UNMERGED_END_STATES = [
  'failed',
  'stopped',
  'no_change',
] as const satisfies readonly FactoryRunState[];

/** A run parked on its issue or its spec: a retry triages it again (no work to keep). */
export const FACTORY_RUN_PARKED_BEFORE_WORK_STATES = [
  'needs_info',
  'needs_spec',
] as const satisfies readonly FactoryRunState[];

/**
 * The states a retry is offered from: a failed run, one waiting for a person,
 * one that ended with no change (a person may disagree), one a member stopped
 * (Stop ends a run, a retry takes it up again with its pull request and
 * branch: issue #611), and one parked on its issue or its spec (triaged
 * again). Not a run awaiting a merge approval.
 */
export const FACTORY_RUN_RETRYABLE_STATES = [
  'failed',
  'waiting_human',
  'no_change',
  'stopped',
  ...FACTORY_RUN_PARKED_BEFORE_WORK_STATES,
] as const satisfies readonly FactoryRunState[];

// ── Reasons ─────────────────────────────────────────────────────────────────

/**
 * Why a run stopped or waits, as a fixed kind. Each kind's stored text is in
 * `FACTORY_RUN_REASON_TEXT` and never changes: rows store it, SQL compares it
 * and metric events are named after it.
 */
export type FactoryRunFixedReasonKind =
  /** The head commit has no verdict of the flow's `review` step. */
  | 'no-review'
  /** The review of the head commit does not allow a merge. */
  | 'review-failed'
  /** The change is high risk and the factory merges only low-risk changes: a member may approve it. */
  | 'high-risk'
  /** The branch no longer contains the commit that was reviewed (a force push). */
  | 'history-rewritten'
  /** Its merge rounds that reached the implementing agent are spent. */
  | 'merge-rounds-spent'
  /** A stacked run whose blocker has not landed, or whose pull request could not be retargeted. */
  | 'stacked'
  /** The merge queue found it may not merge the commit its batch tested, or could not test it. */
  | 'merge-queue'
  /** GitHub refused the merge each time because a branch had just moved. */
  | 'base-moving'
  /** No commit, but unsaved work in its checkout: a person looks. */
  | 'no-change'
  /** Committed but never pushed: the commits are in its kept checkout. */
  | 'not-pushed'
  /** Triage asked questions on the issue. */
  | 'needs-info'
  /** The reviewer ended without a verdict. */
  | 'no-verdict'
  /**
   * Only tests changed, for an issue that asks for a change of behavior: its
   * tests cannot fail on the base commit, so no proof was run (openspec
   * factory-change-kinds, D4).
   */
  | 'proof-impossible'
  /**
   * Its regression proof did not run or end because the runner stayed offline
   * past the proof's grace: nothing is wrong with the change, and a retry
   * proves it once the runner is online. Unlike `runner-interrupted`, the run
   * is parked and nothing resumes it.
   */
  | 'proof-runner-offline'
  /** Its pull request was closed without a merge. */
  | 'pr-closed'
  /** Its pull request has comments the factory has not acted on (openspec factory-pr-comments). */
  | 'pr-comments'
  /**
   * Its step's thread was interrupted by its runner (a restart, the runner
   * offline) and waits to be resumed. Not an outcome: the run keeps its state
   * and step, and the reason is cleared when the thread runs again.
   */
  | 'runner-interrupted'
  /** A preparing run's worktree is being prepared (openspec worktree-setup-queue). */
  | 'preparing'
  /** A preparing run's worktree is ready: it waits for a free slot to start its agent. */
  | 'preparing-ready';

/** The text each fixed kind is stored as. Pinned by a test: changing one strands stored rows. */
export const FACTORY_RUN_REASON_TEXT = {
  'no-review': 'no review',
  'review-failed': 'review failed',
  'high-risk': 'high risk',
  'history-rewritten': 'branch history rewritten',
  'merge-rounds-spent': 'merge rounds spent',
  stacked: 'stacked',
  'merge-queue': 'merge queue',
  'base-moving': 'base keeps moving',
  'no-change': 'no change',
  'not-pushed': 'not pushed',
  'needs-info': 'needs info',
  'no-verdict': 'review gave no verdict',
  'proof-impossible': 'only tests changed',
  'proof-runner-offline': 'runner offline for the regression proof',
  'pr-closed': 'Its pull request was closed without a merge.',
  'pr-comments': 'pull request comments',
  'runner-interrupted': 'waiting for the runner',
  preparing: 'preparing the worktree',
  'preparing-ready': 'worktree ready, waiting for a free slot',
} as const satisfies Record<FactoryRunFixedReasonKind, string>;

/**
 * Whether a run parked with each fixed reason waits on its pull request
 * (openspec factory-delivery, D1): a merge by a person or by GitHub, or the
 * comments on it being acted on. A reason that asks for a decision in funny
 * (an approval, a failed review, a failure at a step) is not delivery. A
 * fixed kind without an entry does not compile.
 */
export const FACTORY_RUN_REASON_DELIVERY = {
  'no-review': false,
  'review-failed': false,
  'high-risk': false,
  'history-rewritten': false,
  'merge-rounds-spent': false,
  stacked: false,
  'merge-queue': false,
  'base-moving': false,
  'no-change': false,
  'not-pushed': false,
  'needs-info': false,
  'no-verdict': false,
  'proof-impossible': false,
  'proof-runner-offline': false,
  'pr-closed': false,
  'pr-comments': true,
  'runner-interrupted': false,
  preparing: false,
  'preparing-ready': false,
} as const satisfies Record<FactoryRunFixedReasonKind, boolean>;

/** What `isFactoryRunInDelivery` reads of a run. */
export interface FactoryRunDeliveryInput {
  state: FactoryRunState;
  failureReason: string | null;
  prUrl: string | null;
  /**
   * The last seen state of its pull request, when the server recorded one;
   * absent or null reads as open (rows from before it was recorded).
   */
  prState?: 'open' | 'merged' | 'closed' | null;
}

/**
 * Whether a run is in delivery: parked with its pull request open, and what it
 * waits on is that pull request (merged by a person or by GitHub, or its
 * comments acted on), not a decision in funny. Decided once, on the server.
 */
export function isFactoryRunInDelivery(run: FactoryRunDeliveryInput): boolean {
  if (run.state !== 'waiting_human' || !run.prUrl) return false;
  if (run.prState && run.prState !== 'open') return false;
  const reason = decodeFactoryRunReason(run.failureReason);
  if (reason === null) return true;
  switch (reason.kind) {
    case 'ci-blocked':
    case 'proof-failed-on-head':
    case 'account-limit':
    case 'preparing-queued':
    case 'gate':
    case 'gate-rejected':
    case 'gate-timed-out':
    case 'message':
      return false;
    default:
      return FACTORY_RUN_REASON_DELIVERY[reason.kind];
  }
}

/**
 * The reason a run waits for a person because its change is high risk and the
 * factory merges only low-risk changes by itself: the one hold a member's
 * merge approval answers.
 */
export const HIGH_RISK_HOLD = FACTORY_RUN_REASON_TEXT['high-risk'];

/** The reason a run in flight shows while its step's thread waits for its runner to resume it. */
export const RUNNER_INTERRUPTED_WAIT = FACTORY_RUN_REASON_TEXT['runner-interrupted'];

/** The reason a run waits for a person because the review of its head did not pass. */
export const REVIEW_FAILED_HOLD = FACTORY_RUN_REASON_TEXT['review-failed'];

/** The reasons the merge gate holds a commit for, as the run stores them in `failureReason`. */
export type MergeGateHoldReason = typeof HIGH_RISK_HOLD | typeof REVIEW_FAILED_HOLD;

/** How a proof that failed on a parked run's new head starts its reason. */
const PROOF_FAILED_ON_HEAD = 'Regression proof failed on the new head ';

/**
 * The reason a run in flight shows while its step's thread waits for its
 * member's provider account usage limit to lift (openspec
 * factory-account-limit-pause, D5): this text, then ` until <ISO 8601>` when
 * the reset time is known. Not an outcome: the run keeps its state and step.
 */
export const ACCOUNT_LIMIT_WAIT = 'account usage limit';
const ACCOUNT_LIMIT_UNTIL = `${ACCOUNT_LIMIT_WAIT} until `;
const PREPARING_QUEUED = 'preparing the worktree, place ';
const PREPARING_QUEUED_PATTERN = /^preparing the worktree, place (\d+) in the (.+) queue$/;
const GATE_OPEN = 'waiting at gate ';
/** A flow step id (`^[a-z][a-z0-9-]*$`), then the gate's message, which may span lines. */
const GATE_OPEN_PATTERN = /^waiting at gate ([a-z][a-z0-9-]*): ([\s\S]*)$/;
const GATE_REJECTED_PATTERN = /^gate ([a-z][a-z0-9-]*) rejected(?:: ([\s\S]*))?$/;
const GATE_TIMED_OUT_PATTERN = /^gate ([a-z][a-z0-9-]*) timed out$/;

/** Why a run stopped or waits. */
export type FactoryRunReason =
  | { kind: FactoryRunFixedReasonKind }
  /** CI could not run for a cause no code change fixes; `text` is the verdict as written. */
  | { kind: 'ci-blocked'; text: string; commit: string | null; causes: CiBlockedCause[] }
  /** A parked run's new head was proved, and the proof does not let it merge. */
  | { kind: 'proof-failed-on-head'; sha: string; finding: string }
  /** Its step's thread waits for the account usage limit to lift; `resetsAt` ISO 8601 or unknown. */
  | { kind: 'account-limit'; resetsAt: string | null }
  /** A preparing run whose setup waits in its project's queue, at `position` (1-based). */
  | { kind: 'preparing-queued'; queue: string; position: number }
  /**
   * A declared gate (an `approval` step, openspec factory-definition-and-measurement
   * D4) waits for a member's answer; `message` is the step's. The run keeps its
   * state and step. Only a member's browser session answers it (`answerGate`):
   * it is no run control, so an agent's factory tools have no way to answer it.
   */
  | { kind: 'gate'; step: string; message: string }
  /** A member rejected the gate and no later step is conditioned on the rejection. */
  | { kind: 'gate-rejected'; step: string; comment: string | null }
  /** Nobody answered the gate within its `timeout_ms`. */
  | { kind: 'gate-timed-out'; step: string }
  /** The server's own text (the flow's error, the merge queue's sentence): shown as written. */
  | { kind: 'message'; text: string };

export type FactoryRunReasonKind = FactoryRunReason['kind'];

// SAFETY: FACTORY_RUN_REASON_TEXT is a literal object keyed by exactly the fixed kinds (`satisfies Record<FactoryRunFixedReasonKind, string>`).
const FIXED_KIND_BY_TEXT = new Map<string, FactoryRunFixedReasonKind>(
  (Object.entries(FACTORY_RUN_REASON_TEXT) as [FactoryRunFixedReasonKind, string][]).map(
    ([kind, text]) => [text, kind],
  ),
);

/** A fixed reason. */
export const factoryRunReason = (kind: FactoryRunFixedReasonKind): FactoryRunReason => ({ kind });

/** The text a fixed reason is stored as. */
export const factoryRunReasonTextOf = (kind: FactoryRunFixedReasonKind): string =>
  FACTORY_RUN_REASON_TEXT[kind];

/** The reason of a proof that failed on a parked run's new head. */
export const proofFailedOnHeadReason = (sha: string, finding: string | undefined) =>
  ({
    kind: 'proof-failed-on-head',
    sha,
    finding: finding ?? 'no regression test',
  }) as const satisfies FactoryRunReason;

/** The reason of a run in flight that waits for the account usage limit to lift. */
export const accountLimitReason = (resetsAt: string | null) =>
  ({ kind: 'account-limit', resetsAt }) as const satisfies FactoryRunReason;

/** The reason of a run waiting at an open gate. */
export const gateOpenReason = (step: string, message: string) =>
  ({ kind: 'gate', step, message }) as const satisfies FactoryRunReason;

/** The reason of a run a member's rejection of a gate stopped. */
export const gateRejectedReason = (step: string, comment: string | null) =>
  ({
    kind: 'gate-rejected',
    step,
    comment: comment?.trim() || null,
  }) as const satisfies FactoryRunReason;

/** The reason of a run whose gate nobody answered in time. */
export const gateTimedOutReason = (step: string) =>
  ({ kind: 'gate-timed-out', step }) as const satisfies FactoryRunReason;

/** What the run stores in `failure_reason` for `reason`. */
export function encodeFactoryRunReason(reason: FactoryRunReason): string {
  switch (reason.kind) {
    case 'ci-blocked':
    case 'message':
      return reason.text;
    case 'proof-failed-on-head':
      return `${PROOF_FAILED_ON_HEAD}${reason.sha}: ${reason.finding}`;
    case 'account-limit':
      return reason.resetsAt ? `${ACCOUNT_LIMIT_UNTIL}${reason.resetsAt}` : ACCOUNT_LIMIT_WAIT;
    case 'preparing-queued':
      return `${PREPARING_QUEUED}${reason.position} in the ${reason.queue} queue`;
    case 'gate':
      return `${GATE_OPEN}${reason.step}: ${reason.message}`;
    case 'gate-rejected':
      return reason.comment
        ? `gate ${reason.step} rejected: ${reason.comment}`
        : `gate ${reason.step} rejected`;
    case 'gate-timed-out':
      return `gate ${reason.step} timed out`;
    default:
      return FACTORY_RUN_REASON_TEXT[reason.kind];
  }
}

/** The reason a stored `failure_reason` holds. Text of no known kind is the server's own `message`. */
export function decodeFactoryRunReason(text: string | null): FactoryRunReason | null {
  if (text === null || text === '') return null;
  const fixed = FIXED_KIND_BY_TEXT.get(text);
  if (fixed) return { kind: fixed };
  if (text === ACCOUNT_LIMIT_WAIT) return accountLimitReason(null);
  if (text.startsWith(ACCOUNT_LIMIT_UNTIL)) {
    return accountLimitReason(text.slice(ACCOUNT_LIMIT_UNTIL.length));
  }
  const queued = PREPARING_QUEUED_PATTERN.exec(text);
  if (queued) return { kind: 'preparing-queued', position: Number(queued[1]), queue: queued[2] };
  // Before the CI and proof patterns: a gate's message or comment is a member's or a flow's text.
  const gate = GATE_OPEN_PATTERN.exec(text);
  if (gate) return gateOpenReason(gate[1], gate[2]);
  const rejected = GATE_REJECTED_PATTERN.exec(text);
  if (rejected) return gateRejectedReason(rejected[1], rejected[2] ?? null);
  const timedOut = GATE_TIMED_OUT_PATTERN.exec(text);
  if (timedOut) return gateTimedOutReason(timedOut[1]);
  const causes = ciBlockedCausesIn(text);
  if (causes) return { kind: 'ci-blocked', text, commit: ciBlockedCommitIn(text), causes };
  if (text.startsWith(PROOF_FAILED_ON_HEAD)) {
    const rest = text.slice(PROOF_FAILED_ON_HEAD.length);
    const colon = rest.indexOf(': ');
    if (colon > 0) {
      return {
        kind: 'proof-failed-on-head',
        sha: rest.slice(0, colon),
        finding: rest.slice(colon + 2),
      };
    }
  }
  return { kind: 'message', text };
}

/** Whether `text` is a blocked CI verdict (`CI_BLOCKED_REASON`). */
export const isCiBlockedText = (text: string): boolean => text.includes(CI_BLOCKED_REASON);

// ── Controls ────────────────────────────────────────────────────────────────

/** The controls the run control has, each a legal move from the run's stored state. */
export const FACTORY_RUN_CONTROLS = [
  'retry',
  'stop',
  'mark-done',
  'hold',
  'release',
  'close-replaced-pr',
  'approve-merge',
] as const;

export type FactoryRunControl = (typeof FACTORY_RUN_CONTROLS)[number];

/** What `offeredFactoryRunControls` reads of a run. */
export interface FactoryRunOfferInput {
  state: FactoryRunState;
  failureReason: string | null;
  prUrl: string | null;
  risk: { level: 'low' | 'high'; headSha: string } | null;
}

/** What it needs besides the run: the issue's newest run, when a newer one replaced it. */
export interface FactoryRunOfferContext {
  replacement: { prUrl: string | null } | null;
}

/** The number of a GitHub pull request URL, or null. */
function pullNumber(url: string | null): number | null {
  const match = url?.match(/\/pull\/(\d+)/)?.[1];
  return match ? Number(match) : null;
}

/**
 * Held at the merge because its change is high risk, with its classified high
 * head commit: what a member's merge approval answers (`approveMerge`).
 */
export function isFactoryRunAwaitingApproval(
  run: Pick<FactoryRunOfferInput, 'state' | 'failureReason' | 'risk'>,
): boolean {
  return (
    run.state === 'waiting_human' &&
    run.failureReason === HIGH_RISK_HOLD &&
    run.risk?.level === 'high' &&
    Boolean(run.risk.headSha)
  );
}

/**
 * Waiting at a declared gate that is still open: in flight, its step waits for
 * a member's answer. The board shows the gate's approve and reject actions
 * (`factory.answerGate`, a member's browser session only); it is not one of
 * the run's controls, so no agent tool answers it. The run counts as needing a
 * person. A rejected or timed-out gate parks the run (`waiting_human`), which
 * offers retry and hold like any other parked run.
 */
export function isFactoryRunAtGate(
  run: Pick<FactoryRunOfferInput, 'state' | 'failureReason'>,
): boolean {
  return (
    isFactoryRunInFlight(run.state) && decodeFactoryRunReason(run.failureReason)?.kind === 'gate'
  );
}

/**
 * Whether a newer run of the issue replaced this one and its own pull request
 * may be closed: it ended without merging, has a pull request, and that is not
 * the newer run's. Whether the pull request is still open is GitHub's to say.
 */
function closesReplacedPr(run: FactoryRunOfferInput, context: FactoryRunOfferContext): boolean {
  if (!context.replacement || (run.state !== 'failed' && run.state !== 'stopped')) return false;
  const number = pullNumber(run.prUrl);
  return number !== null && number !== pullNumber(context.replacement.prUrl);
}

/** Why each control is refused when the run does not offer it. */
export const FACTORY_RUN_CONTROL_REFUSALS: Readonly<Record<FactoryRunControl, string>> = {
  retry:
    'Only a failed run, one waiting for you (not for a merge approval), one that ended with no change or one parked on its issue or spec can be retried.',
  stop: 'The run has already ended.',
  'mark-done': 'Only a run that ended with no change or was stopped can be archived.',
  hold: 'Only a run waiting for a person or ended without merging can be put on hold.',
  release: 'The run is not on hold.',
  'close-replaced-pr':
    'Only a run that ended without merging, with a pull request of its own, and that a newer run of its issue replaced can have its pull request closed.',
  'approve-merge': 'Only a run waiting for your approval of a high-risk change can be approved.',
};

/**
 * The controls a run offers now, decided from the stored run alone. Whether
 * the caller may use them (`steer`, a browser session for an approval) is the
 * caller's check.
 */
export function offeredFactoryRunControls(
  run: FactoryRunOfferInput,
  context: FactoryRunOfferContext,
): FactoryRunControl[] {
  const awaitingApproval = isFactoryRunAwaitingApproval(run);
  const offers: Record<FactoryRunControl, boolean> = {
    retry: FACTORY_RUN_RETRYABLE_STATES.some((state) => state === run.state) && !awaitingApproval,
    stop: !isFactoryRunEnded(run.state),
    'mark-done': canMarkFactoryRunDone(run.state),
    hold: canHoldFactoryRun(run.state),
    release: run.state === 'on_hold',
    'close-replaced-pr': closesReplacedPr(run, context),
    'approve-merge': awaitingApproval,
  };
  return FACTORY_RUN_CONTROLS.filter((control) => offers[control]);
}
