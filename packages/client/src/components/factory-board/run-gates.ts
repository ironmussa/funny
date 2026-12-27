/**
 * The quality gates a run has a result for, as chips on its board card
 * (openspec factory-pipeline-board): risk, the latest review, the regression
 * proof and CI; and what stopped a parked run, for the card's error icon
 * (`factoryRunProblem`). A gate the run has not reached has no chip, nor has a gate
 * whose result needs no look: a passed review of the head commit, a passed or
 * skipped proof (of any commit: the detail panel says which), and CI rounds
 * that are over (their history is in the detail panel; only running CI shows).
 */
import { encodeFactoryRunReason, type FactoryRunReason } from '@funny/shared/contracts/factory';
import { displayRiskReason, isFactoryRunEnded } from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';

import type { FactoryRun } from '@/lib/api/factory';
import type { FactoryWaitReason } from '@/lib/api/factory';
import {
  ciBlockedCauseLabel,
  factoryRunReasonDetail,
  factoryRunReasonText,
  factoryRunReviewLabel,
  factoryRunStateLabel,
  factoryWaitReasonText,
  factoryWaitShortLabel,
  isFactoryRunAwaitingMergeApproval,
  isFactoryRunNotPushed,
  isFactoryRunUnsavedWork,
} from '@/lib/factory-run-labels';

import { plainFactoryReason } from './run-dependencies';
import { factoryRunWaitingText } from './run-waiting';

export type FactoryGateId = 'wait' | 'risk' | 'review' | 'proof' | 'ci';
export type FactoryGateTone = 'pass' | 'fail' | 'warn' | 'neutral';

export interface FactoryGateChip {
  id: FactoryGateId;
  tone: FactoryGateTone;
  label: string;
  /** Shown on hover: the reasons, the commit, the counts. */
  detail?: string;
  /** The result is for an older commit than the pull request's head. */
  stale: boolean;
}

const short = (sha: string) => sha.slice(0, 7);

/** Chip labels start with a capital, like every other chip on the card. */
const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const PROOF_TONE: Record<'pass' | 'fail' | 'skipped', FactoryGateTone> = {
  pass: 'pass',
  fail: 'fail',
  skipped: 'neutral',
};

/** The pull request's head as the run knows it: its last classified commit, else its last reviewed or proved one. */
function headOf(run: Pick<FactoryRun, 'risk' | 'reviews' | 'regressionProof'>): string | null {
  return run.risk?.headSha ?? run.reviews.at(-1)?.sha ?? run.regressionProof?.headSha ?? null;
}

type GateRun = Pick<
  FactoryRun,
  | 'risk'
  | 'reviews'
  | 'regressionProof'
  | 'metrics'
  | 'state'
  | 'reason'
  | 'currentStep'
  | 'waitReason'
  | 'triage'
> &
  Partial<Pick<FactoryRun, 'activeWait'>>;

/**
 * The merge gate parked the run for its risk. Its card then says so on the
 * High risk chip's tooltip instead of in a line of its own.
 */
export function isFactoryRunHeldForRisk(run: Pick<FactoryRun, 'state' | 'reason'>): boolean {
  return run.state === 'waiting_human' && run.reason?.kind === 'high-risk';
}

/**
 * The run waits for a person for a recorded reason, which the card shows in
 * a chip (the High risk chip, the failed review's) or its error icon
 * (`factoryRunProblem`), so the card has no line for it.
 */
function isFactoryRunReasonOnChip(run: Pick<FactoryRun, 'state' | 'reason'>): boolean {
  return run.state === 'waiting_human' && run.reason !== null;
}

/** The problem's title: the parked run's kind of problem, else the step that failed. */
function problemLabel(t: TFunction, run: GateRun, reason: FactoryRunReason): string {
  if (isFactoryRunUnsavedWork(run)) return t('factoryBoard.problem.noCommit', 'No commit');
  if (isFactoryRunNotPushed(run)) return t('factoryBoard.problem.notPushed', 'Not pushed');
  switch (reason.kind) {
    case 'no-review':
      return t('factoryBoard.problem.noReview', 'No review');
    case 'history-rewritten':
      return t('factoryBoard.problem.rewritten', 'Branch rewritten');
    case 'no-verdict':
      return t('factoryBoard.problem.noVerdict', 'No verdict');
    default:
      return stepFailedLabel(t, run, encodeFactoryRunReason(reason));
  }
}

/** "<Step> failed" for the step that stopped the run, else a plain "Problem". */
function stepFailedLabel(t: TFunction, run: GateRun, reason: string): string {
  // A step's failure is recorded as `<step>[<action>] failed: …`.
  const step = run.currentStep ?? /^([\w-]+)\[[^\]]*\] failed/.exec(reason)?.[1] ?? null;
  if (!step) return t('factoryBoard.problem.other', 'Problem');
  return sentenceCase(
    t('factoryBoard.problem.stepFailed', '{{step}} failed', { step: step.replace(/[-_]+/g, ' ') }),
  );
}

/** What stopped a parked run, for the error icon on its card: what it is, what to do, the full reason. */
export interface FactoryRunProblem {
  /** The kind of problem in a few words ("CI blocked · Actions budget", "Implement failed"). */
  title: string;
  /** What the member can do about it, when the factory knows. */
  advice?: string;
  /** The reason the run recorded, in plain words. */
  detail: string;
}

const MAX_PROBLEM_DETAIL = 600;

const clipped = (text: string) =>
  text.length > MAX_PROBLEM_DETAIL ? `${text.slice(0, MAX_PROBLEM_DETAIL - 1)}…` : text;

/**
 * CI that could not run (a GitHub limit, a status whose service failed, a
 * check waiting for approval): no code change fixes it, so the advice says
 * what the member does instead.
 */
function ciBlockedProblem(t: TFunction, reason: FactoryRunReason): FactoryRunProblem | null {
  if (reason.kind !== 'ci-blocked') return null;
  const [cause] = reason.causes;
  return {
    title: cause
      ? t('factoryBoard.problem.ciBlockedBy', 'CI blocked · {{cause}}', {
          cause: ciBlockedCauseLabel(t, cause),
        })
      : t('factoryBoard.problem.ciBlocked', 'CI blocked'),
    advice: cause
      ? t(
          'factoryBoard.problem.ciBlockedLimitAdvice',
          'GitHub could not run the checks: a limit on the repository owner’s account. No code change fixes this. Raise the Actions budget or free artifact storage in GitHub’s billing settings, then retry.',
        )
      : t(
          'factoryBoard.problem.ciBlockedAdvice',
          'The checks could not run, and no code change fixes this. See the check, then retry.',
        ),
    detail: clipped(plainFactoryReason(reason.text)),
  };
}

/**
 * What stopped a parked run, or null. A risk hold and a failed review have
 * their own chip, so they have none; neither has a run that is not parked.
 */
export function factoryRunProblem(t: TFunction, run: GateRun): FactoryRunProblem | null {
  const reason = run.reason;
  if (!isFactoryRunReasonOnChip(run) || !reason) return null;
  if (reason.kind === 'high-risk' || reason.kind === 'review-failed') return null;
  const blocked = ciBlockedProblem(t, reason);
  if (blocked) return blocked;
  return {
    title: problemLabel(t, run, reason),
    detail: clipped(
      plainFactoryReason(factoryRunWaitingText(t, run) ?? factoryRunReasonText(t, reason)),
    ),
  };
}

/** A run held for its risk: what makes it risky, and that a member may approve it. */
function riskHoldInfo(t: TFunction, run: StoppedRun): FactoryRunProblem {
  const reasons = run.risk?.reasons.map(displayRiskReason) ?? [];
  const info: FactoryRunProblem = {
    title: t('factory.risk.high', 'High risk'),
    detail: clipped(reasons.join('\n') || (factoryRunReasonDetail(t, run) ?? '')),
  };
  if (isFactoryRunAwaitingMergeApproval(run)) {
    info.advice = t(
      'factoryBoard.problem.highRiskAdvice',
      'Review the pull request, then approve the merge here.',
    );
  }
  return info;
}

/** What triage asked or proposed, under the line that says it did. */
function parkedText(t: TFunction, run: StoppedRun): string {
  const text = factoryRunWaitingText(t, run) ?? factoryRunStateLabel(t, run.state);
  const items = run.state === 'needs_info' ? (run.triage?.items ?? []) : [];
  return [text, ...items.map((item) => `• ${item}`)].join('\n');
}

type StoppedRun = GateRun & Pick<FactoryRun, 'hold' | 'controls' | 'spec'>;

/**
 * Why a run in the phases board's Stopped column is there, for the icon on its
 * card. Unlike `factoryRunProblem` it answers for every stop (a failure, a
 * question, a risk hold, a member's hold), since that card has no gate chips.
 */
export function factoryRunStopInfo(t: TFunction, run: StoppedRun): FactoryRunProblem {
  if (run.state === 'on_hold') {
    const title = factoryRunStateLabel(t, run.state);
    return { title, detail: clipped(run.hold?.reason || title) };
  }
  const problem = factoryRunProblem(t, run);
  if (problem) return problem;
  if (isFactoryRunHeldForRisk(run)) return riskHoldInfo(t, run);
  const { reason } = run;
  if (reason && (run.state === 'waiting_human' || isFactoryRunEnded(run.state))) {
    return {
      title:
        reason.kind === 'review-failed'
          ? t('factory.review.failed', 'Review failed')
          : problemLabel(t, run, reason),
      detail: clipped(plainFactoryReason(factoryRunReasonDetail(t, run) ?? '')),
    };
  }
  return { title: factoryRunStateLabel(t, run.state), detail: clipped(parkedText(t, run)) };
}

function riskChip(t: TFunction, run: GateRun): FactoryGateChip | null {
  const risk = run.risk;
  if (!risk) return null;
  const high = risk.level === 'high';
  const chip: FactoryGateChip = {
    id: 'risk',
    tone: high ? 'warn' : 'pass',
    label: high ? t('factory.risk.high', 'High risk') : t('factory.risk.low', 'Low risk'),
    stale: false,
  };
  const lines = [
    ...(isFactoryRunHeldForRisk(run) && run.reason ? [factoryRunReasonText(t, run.reason)] : []),
    ...(high ? risk.reasons.map(displayRiskReason) : []),
  ];
  if (lines.length > 0) chip.detail = lines.join('\n');
  return chip;
}

function reviewChip(t: TFunction, run: GateRun, head: string | null): FactoryGateChip | null {
  const review = factoryRunReviewLabel(t, run);
  const last = run.reviews.at(-1);
  if (!review || !last) return null;
  return {
    id: 'review',
    tone: review.passed ? 'pass' : 'fail',
    label: review.text,
    detail: short(last.sha),
    stale: head !== null && last.sha !== head,
  };
}

function proofChip(
  t: TFunction,
  proof: NonNullable<FactoryRun['regressionProof']>,
  head: string | null,
): FactoryGateChip {
  const labels = {
    pass: t('factoryBoard.proof.pass', 'Proof passed'),
    fail: t('factoryBoard.proof.fail', 'Proof failed'),
    skipped: t('factoryBoard.proof.skipped', 'No proof needed'),
  };
  return {
    id: 'proof',
    tone: PROOF_TONE[proof.verdict],
    label: labels[proof.verdict],
    detail: proof.finding ?? short(proof.headSha),
    stale: head !== null && proof.headSha !== head,
  };
}

/** CI shows only while it runs; how many rounds it took is in the detail panel. */
function ciChip(t: TFunction, run: GateRun): FactoryGateChip | null {
  // Its checks passed and it waits for another run: the state chip says which.
  if (run.state !== 'waiting_ci' || run.activeWait?.kind === 'blocker') return null;
  const { ciRounds, ciRed, conflicts } = run.metrics;
  const chip: FactoryGateChip = {
    id: 'ci',
    tone: 'neutral',
    label: t('factoryBoard.ci.running', 'CI running'),
    stale: false,
  };
  if (ciRounds > 0) {
    chip.detail = t(
      'factoryBoard.ci.roundsDetail',
      'Round {{round}} · {{red}} red · {{conflicts}} conflicts',
      {
        round: ciRounds + 1,
        red: ciRed,
        conflicts,
      },
    );
  }
  return chip;
}

/** A review chip only says something when it failed or is for an older commit. */
function reviewWorthShowing(chip: FactoryGateChip | null): FactoryGateChip | null {
  if (!chip || chip.stale) return chip;
  return chip.tone === 'fail' ? chip : null;
}

/** A proof chip only says something when it failed. */
function proofWorthShowing(chip: FactoryGateChip | null): FactoryGateChip | null {
  return chip?.tone === 'fail' ? chip : null;
}

/** Why a queued run waits that is a problem (it will not start by itself), not a turn in line. */
const BLOCKING_WAITS: ReadonlySet<FactoryWaitReason['kind']> = new Set([
  'blocker-not-sent',
  'blocker-failed',
  'circular',
  'blockers-unreadable',
  'proof-not-configured',
  'lane-ambiguous',
  'lane-invalid',
  'base-incident',
  'base-missing',
]);

/** Waits that end by themselves once a person acted elsewhere: an approval, a limit on GitHub. */
const NEEDS_A_PERSON_FIRST: ReadonlySet<FactoryWaitReason['kind']> = new Set([
  'paths-awaiting-approval',
  'ci-limit',
]);

/** A wait on a limit that holds every new run, or null for any other wait. */
function limitWaitLabel(t: TFunction, kind: FactoryWaitReason['kind']): string | null {
  if (kind === 'ci-limit') return t('factoryBoard.wait.ciLimit', 'GitHub is not running CI');
  if (kind === 'account-usage') {
    return t('factoryBoard.wait.accountUsage', '5-hour usage at the threshold');
  }
  return null;
}

function waitLabel(t: TFunction, reason: FactoryWaitReason): string {
  // A wait on other issues reads as everywhere else: "Waiting for #X · cause" / "Blocked by #X · cause".
  const short = factoryWaitShortLabel(t, reason) ?? limitWaitLabel(t, reason.kind);
  if (short) return short;
  switch (reason.kind) {
    case 'circular':
      return t('factoryBoard.wait.circular', 'Circular dependency');
    case 'blockers-unreadable':
      return t('factoryBoard.wait.unreadable', 'Blockers unreadable');
    case 'proof-not-configured':
      return t('factoryBoard.wait.noProofRules', 'No proof rules');
    case 'no-free-slot':
      return t('factoryBoard.wait.noFreeSlot', 'No free slot');
    case 'lane-ambiguous':
      return t('factoryBoard.wait.laneAmbiguous', 'Several feature labels');
    case 'lane-invalid':
      return t('factoryBoard.wait.laneInvalid', 'Feature label not usable');
    case 'base-incident':
      return t('factoryBoard.wait.baseIncident', '{{branch}} is red', {
        branch: reason.detail ?? '',
      });
    case 'base-missing':
      return t(
        'factoryBoard.wait.baseMissing',
        'base branch `{{branch}}` no longer exists on GitHub',
        { branch: reason.detail ?? '' },
      );
    default:
      // A wait on issues with no issue listed: the full sentence.
      return factoryWaitReasonText(t, reason);
  }
}

/** Why a queued run is not admitted yet: red when it will not start by itself. */
function waitChip(t: TFunction, run: GateRun): FactoryGateChip | null {
  if (run.state !== 'requested' || !run.waitReason) return null;
  const kind = run.waitReason.kind;
  return {
    id: 'wait',
    tone: BLOCKING_WAITS.has(kind) ? 'fail' : NEEDS_A_PERSON_FIRST.has(kind) ? 'warn' : 'neutral',
    label: waitLabel(t, run.waitReason),
    detail: factoryWaitReasonText(t, run.waitReason),
    stale: false,
  };
}

export function factoryRunGateChips(t: TFunction, run: GateRun): FactoryGateChip[] {
  const head = headOf(run);
  const chips = [
    waitChip(t, run),
    riskChip(t, run),
    reviewWorthShowing(reviewChip(t, run, head)),
    proofWorthShowing(run.regressionProof ? proofChip(t, run.regressionProof, head) : null),
    ciChip(t, run),
  ];
  return chips.filter((chip) => chip !== null);
}
