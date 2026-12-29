import type { CICheck } from '@funny/shared';
import type { TFunction } from 'i18next';

import { checkTiming, formatActionDuration } from '@/lib/github-actions';
import { elapsedMinutesLabel } from '@/lib/thread-utils';

/** How long ago, or null when GitHub gave no such time. */
function agoLabel(date: string | null, t: TFunction): string | null {
  const ms = date ? Date.now() - Date.parse(date) : NaN;
  return Number.isNaN(ms) ? null : elapsedMinutesLabel(Math.max(0, Math.floor(ms / 60_000)), t);
}

/** What a finished check says with its duration, and without one. */
const FINISHED_TEXT: Partial<
  Record<NonNullable<CICheck['conclusion']>, { timed: string; plain: string }>
> = {
  success: { timed: 'review.ci.outcome.successIn', plain: 'review.ci.state.success' },
  failure: { timed: 'review.ci.outcome.failureAfter', plain: 'review.ci.state.failure' },
  timed_out: { timed: 'review.ci.outcome.timedOutAfter', plain: 'review.ci.outcome.timedOut' },
  cancelled: { timed: 'review.ci.outcome.cancelledAfter', plain: 'review.ci.state.cancelled' },
};
const COMPLETED_TEXT = {
  timed: 'review.ci.outcome.completedIn',
  plain: 'review.ci.outcome.completed',
};

/** A check's outcome with its time, as GitHub says it: "Successful in 5s", "Skipped 50m ago". */
export function checkOutcomeText(check: CICheck, t: TFunction): string {
  const timing = checkTiming(check);
  if (check.status !== 'completed') {
    if (timing?.kind !== 'started') {
      return check.status === 'queued'
        ? t('review.ci.state.queued', 'Queued')
        : t('review.ci.state.inProgress', 'In progress');
    }
    const minutes = Math.floor(timing.elapsedMs / 60_000);
    return minutes < 1
      ? t('review.ci.startedJustNow', 'Started just now')
      : t('review.ci.startedAgo', {
          time: elapsedMinutesLabel(minutes, t),
          defaultValue: 'Started {{time}} ago',
        });
  }
  if (check.conclusion === 'skipped') {
    const time = agoLabel(check.completed_at ?? check.started_at, t);
    return time
      ? t('review.ci.outcome.skippedAgo', { time, defaultValue: 'Skipped {{time}} ago' })
      : t('review.ci.state.skipped', 'Skipped');
  }
  const text = (check.conclusion && FINISHED_TEXT[check.conclusion]) || COMPLETED_TEXT;
  return timing?.kind === 'took'
    ? t(text.timed, { time: formatActionDuration(timing.durationMs) })
    : t(text.plain);
}
