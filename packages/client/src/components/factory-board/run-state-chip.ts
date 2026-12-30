/**
 * The state chip of a factory board card: a column holds several states (a
 * person's column holds failed, waiting and needs-info runs; the done column
 * merged, stopped and split ones), so the card says which one it is.
 */
import type { FactoryGithubWait, FactoryRunWait } from '@funny/shared/contracts/factory-run-waits';
import type { TFunction } from 'i18next';

import type { LabelBadgeTone } from '@/components/ui/label-badge';
import type { FactoryRun } from '@/lib/api/factory';
import { factoryRunStateLabel } from '@/lib/factory-run-labels';

import { plainFactoryReason } from './run-dependencies';
import { factoryRunThreadLinks } from './run-detail/thread-links';
import { factoryRunWaitingText } from './run-waiting';

const TONE_OF = {
  requested: 'neutral',
  queued: 'neutral',
  triaging: 'info',
  needs_info: 'warning',
  needs_spec: 'warning',
  preparing: 'info',
  working: 'info',
  pr_open: 'info',
  waiting_ci: 'info',
  fixing: 'warning',
  reviewing: 'info',
  merging: 'info',
  waiting_human: 'warning',
  merged: 'success',
  no_change: 'neutral',
  done: 'success',
  failed: 'danger',
  stopped: 'neutral',
  on_hold: 'neutral',
} satisfies Record<FactoryRun['state'], LabelBadgeTone>;

const TONES: ReadonlyMap<string, LabelBadgeTone> = new Map(Object.entries(TONE_OF));

export const factoryRunStateTone = (state: string): LabelBadgeTone => TONES.get(state) ?? 'neutral';

export interface FactoryRunStateChip {
  label: string;
  tone: LabelBadgeTone;
  /** What the state means for this run (the questions triage asked, why it failed): the chip's tooltip. */
  detail?: string;
}

/**
 * The chip of a run whose issue triage found nothing left to do for (already
 * done, or nothing to change in the code). An issue the factory could not
 * close waits for a person to close it: a warning.
 */
function closedByTriageChip(
  t: TFunction,
  run: Pick<FactoryRun, 'state' | 'triage'>,
): FactoryRunStateChip | null {
  const closed = run.state === 'done';
  if (run.triage?.decision === 'already_done') {
    return {
      label: t('factory.state.alreadyDone', 'Already done'),
      tone: closed ? 'success' : 'warning',
    };
  }
  if (run.triage?.decision === 'not_actionable') {
    return {
      label: t('factory.state.notActionable', 'Nothing to change'),
      tone: closed ? 'neutral' : 'warning',
    };
  }
  return null;
}

/**
 * Why a high-risk run needs an approval; while it still waits for the merge
 * lane it is not held yet, so the approval is not offered until it is.
 */
function needsApprovalDetail(
  t: TFunction,
  lane: Extract<FactoryRunWait, { kind: 'needs-approval' }>['lane'],
): string {
  if (!lane) {
    return t(
      'factory.state.needsApprovalDetail',
      'Review passed, but the change is high risk: it merges once a member approves it.',
    );
  }
  return lane.behindIssue === null
    ? t(
        'factory.state.needsApprovalLane',
        'Review passed, but the change is high risk. It waits for the merge lane; once it has it, it waits for a member to approve it.',
      )
    : t(
        'factory.state.needsApprovalLaneBehind',
        'Review passed, but the change is high risk. It waits for the merge lane (behind #{{issue}}); once it has it, it waits for a member to approve it.',
        { issue: lane.behindIssue },
      );
}

/** The chip of a run whose checks GitHub does not let the factory read now. */
function githubWaitChip(t: TFunction, wait: FactoryGithubWait): FactoryRunStateChip {
  const reset = wait.resetAt ? new Date(wait.resetAt) : null;
  const known = reset !== null && !Number.isNaN(reset.getTime());
  return {
    label: known
      ? t('factory.state.waitingGithubUntil', 'Waiting for GitHub until {{time}}', {
          time: reset.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        })
      : t('factory.state.waitingGithub', 'Waiting for GitHub'),
    tone: 'info',
    detail:
      wait.cause === 'rate-limited'
        ? t(
            'factory.state.waitingGithubRateLimit',
            "GitHub's API rate limit is used up, so the checks cannot be read. The factory looks again on its own.",
          )
        : t(
            'factory.state.waitingGithubFailed',
            'GitHub did not answer the last look at the checks. The factory looks again on its own.',
          ),
  };
}

/**
 * The chip of what an admitted run waits for, as the server decided it
 * (`activeWait`, openspec factory-run-waits): worded here, never worked
 * out again from the run's state, step or reviews.
 */
function factoryRunWaitChip(t: TFunction, wait: FactoryRunWait): FactoryRunStateChip {
  switch (wait.kind) {
    case 'blocker':
      return {
        label: t('factory.state.waitingForBlocker', 'Waiting for #{{issue}} to merge', {
          issue: wait.issue,
        }),
        tone: 'neutral',
        detail: t(
          'factory.state.waitingForBlockerDetail',
          'Its checks passed. It builds on the pull request of #{{issue}} and goes on by itself once that one merges.',
          { issue: wait.issue },
        ),
      };
    case 'merge-lane':
      return {
        label:
          wait.behindIssue === null
            ? t('factory.state.mergeLane', 'Waiting for merge lane')
            : t('factory.state.mergeLaneBehind', 'Waiting for merge lane (behind #{{issue}})', {
                issue: wait.behindIssue,
              }),
        tone: 'info',
        detail: t(
          'factory.state.mergeLaneDetail',
          'Review passed. The repository merges one pull request at a time; this one merges when the lane is free.',
        ),
      };
    case 'needs-approval':
      return {
        label: t('factory.state.needsApproval', 'Needs approval'),
        tone: 'warning',
        detail: needsApprovalDetail(t, wait.lane),
      };
    case 'merging-ci':
      return {
        label: t('factory.state.mergingCi', 'Merging · CI running'),
        tone: 'info',
        detail:
          wait.pendingChecks.length > 0
            ? t(
                'factory.state.mergingCiPending',
                'It merges once its checks pass. Waiting on: {{checks}}',
                {
                  checks: wait.pendingChecks.join(', '),
                },
              )
            : t('factory.state.mergingCiDetail', 'It merges once its checks pass.'),
      };
    case 'merge-queue':
      return {
        label:
          wait.position === null
            ? t('factory.state.mergeQueue', "In GitHub's merge queue")
            : t('factory.state.mergeQueueAt', "In GitHub's merge queue · #{{position}}", {
                position: wait.position,
              }),
        tone: 'info',
        detail: t(
          'factory.state.mergeQueueDetail',
          'GitHub tests the change on the current base and merges it when its turn comes.',
        ),
      };
    case 'github':
      return githubWaitChip(t, wait);
  }
}

/**
 * The chip of the run's wait, when the server says it waits for something:
 * it comes before anything its state, column or thread icon would say.
 */
function waitChipOf(
  t: TFunction,
  run: { activeWait?: FactoryRunWait | null },
): FactoryRunStateChip | null {
  return run.activeWait ? factoryRunWaitChip(t, run.activeWait) : null;
}

/**
 * What the card's state chip says: what the run waits for when the server
 * says it waits for something; a run the factory split, or whose work
 * existing issues track, says so instead of "Done".
 */
export function factoryRunStateChip(
  t: TFunction,
  run: Pick<FactoryRun, 'state' | 'triage'> & {
    delivery?: boolean;
    activeWait?: FactoryRunWait | null;
  },
): FactoryRunStateChip {
  const waiting = waitChipOf(t, run);
  if (waiting) return waiting;
  // Its pull request waits to be merged: not a person's call in funny, and not finished.
  if (run.delivery) {
    return { label: t('factory.state.awaitingMerge', 'In delivery'), tone: 'info' };
  }
  if ((run.triage?.splitInto?.length ?? 0) > 0 && run.state === 'done') {
    return { label: t('factory.state.split', 'Split'), tone: 'info' };
  }
  const existing = run.state === 'done' ? (run.triage?.existing ?? []) : [];
  if (existing.length > 0) {
    // Its work is in other issues, still to be done: not "Done".
    return {
      label:
        existing.length === 1
          ? t('factory.state.tracked', 'Tracked #{{issue}}', { issue: existing[0] })
          : t('factory.state.trackedMore', 'Tracked #{{issue}} +{{count}}', {
              issue: existing[0],
              count: existing.length - 1,
            }),
      tone: 'info',
    };
  }
  const closed = closedByTriageChip(t, run);
  if (closed) return closed;
  if (run.state === 'needs_info' && run.triage?.decision === 'too_big') {
    return { label: t('factory.state.tooBig', 'Too big'), tone: 'warning' };
  }
  return {
    label: factoryRunStateLabel(t, run.state) ?? run.state,
    tone: factoryRunStateTone(run.state),
  };
}

/**
 * Waiting for you is what the "Needs a person" column means, and in queue what
 * the Queue column means: the other states there (failed, needs info, no
 * change; admitted) keep their chip to tell them apart.
 */
// factory-vocabulary-allow: which states a board column already says, a layout choice.
const SHOWN_BY_COLUMN: ReadonlySet<FactoryRun['state']> = new Set(['waiting_human', 'requested']);

/** States a thread's status icon already shows. */
// factory-vocabulary-allow: which states a thread icon already shows, a layout choice.
const SHOWN_BY_THREAD_ICON: ReadonlySet<FactoryRun['state']> = new Set(['working', 'stopped']);

/** States whose explanation is the state chip's tooltip; a queued run's wait has its own chip. */
// factory-vocabulary-allow: which states the chip's tooltip explains, a layout choice.
const EXPLAINED_BY_STATE: ReadonlySet<FactoryRun['state']> = new Set([
  'needs_info',
  'needs_spec',
  'done',
  'no_change',
  'failed',
]);

const MAX_DETAIL = 600;

type StartedRun = Pick<
  FactoryRun,
  'threadIds' | 'triage' | 'stepOptions' | 'reviews' | 'roleThreads'
>;

/**
 * Whether the run started an agent. A triage's thread is not in `threadIds`:
 * it is named by the triage's answer or `roleThreads`, as the card's link reads it.
 */
function startedAnAgent(run: StartedRun): boolean {
  return run.threadIds.length > 0 || factoryRunThreadLinks(run).length > 0;
}

/**
 * A stopped run that never started an agent: taken out of the queue, or
 * stopped before its flow's first step. Said so, since the card has nothing else.
 */
function stoppedBeforeStartChip(
  t: TFunction,
  run: StartedRun & Pick<FactoryRun, 'state' | 'admittedAt'>,
): FactoryRunStateChip | null {
  if (run.state !== 'stopped' || startedAnAgent(run)) return null;
  return {
    label: t('factory.state.notStarted', 'Not started'),
    tone: 'neutral',
    detail:
      run.admittedAt === null
        ? t(
            'factory.state.notStartedQueued',
            'Taken out of the queue before it started: no agent ran, no branch or pull request',
          )
        : t(
            'factory.state.notStartedStopped',
            'Stopped before its first step: no agent ran, no branch or pull request',
          ),
  };
}

/**
 * The board card's state chip, or null when the card shows the state without
 * it. A run with no thread has its state dot for its icon.
 * What the state means for this run is the chip's tooltip, not a line of text.
 */
export function factoryBoardStateChip(
  t: TFunction,
  run: Pick<
    FactoryRun,
    | 'state'
    | 'triage'
    | 'waitReason'
    | 'reason'
    | 'threadIds'
    | 'admittedAt'
    | 'stepOptions'
    | 'reviews'
    | 'roleThreads'
  > &
    Partial<Pick<FactoryRun, 'hold' | 'activeWait'>>,
  hasThread: boolean,
): FactoryRunStateChip | null {
  const waiting = waitChipOf(t, run);
  if (waiting) return waiting;
  if (SHOWN_BY_COLUMN.has(run.state)) return null;
  if (run.state === 'on_hold') {
    // Why a person put it on hold is what the chip explains.
    const reason = run.hold?.reason;
    return { ...factoryRunStateChip(t, run), ...(reason && { detail: reason }) };
  }
  if (hasThread && SHOWN_BY_THREAD_ICON.has(run.state)) return null;
  const notStarted = stoppedBeforeStartChip(t, run);
  if (notStarted) return notStarted;
  const chip = factoryRunStateChip(t, run);
  const why = EXPLAINED_BY_STATE.has(run.state) ? factoryRunWaitingText(t, run) : null;
  if (!why) return chip;
  const detail = plainFactoryReason(why);
  return {
    ...chip,
    detail: detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL - 1)}…` : detail,
  };
}
