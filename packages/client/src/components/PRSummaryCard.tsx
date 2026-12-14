import type { CICheck } from '@funny/shared';
import { Check, CircleDashed, CircleSlash, CircleStop, Clock, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';

export { MergeStatus, ReviewDecisionBadge } from '@/components/pull-requests/PRStatusBadges';

/** The state a check, workflow run, job or step is drawn in. */
type CheckState =
  | 'queued'
  | 'in_progress'
  | 'success'
  | 'failure'
  | 'skipped'
  | 'cancelled'
  | 'unknown';

const CONCLUSION_STATES: Partial<Record<NonNullable<CICheck['conclusion']>, CheckState>> = {
  success: 'success',
  neutral: 'success',
  failure: 'failure',
  timed_out: 'failure',
  startup_failure: 'failure',
  action_required: 'failure',
  skipped: 'skipped',
  cancelled: 'cancelled',
};

/** Which icon a check gets: GitHub's states, with a few conclusions folded together. */
function checkState(check: Pick<CICheck, 'status' | 'conclusion'>): CheckState {
  if (check.status === 'in_progress') return 'in_progress';
  // GitHub also reports `waiting`, `pending` and `requested`: all not started yet.
  if (check.status !== 'completed') return 'queued';
  return (check.conclusion && CONCLUSION_STATES[check.conclusion]) || 'unknown';
}

const STATE_LABELS: Record<CheckState, { key: string; label: string }> = {
  queued: { key: 'review.ci.state.queued', label: 'Queued' },
  in_progress: { key: 'review.ci.state.inProgress', label: 'In progress' },
  success: { key: 'review.ci.state.success', label: 'Succeeded' },
  failure: { key: 'review.ci.state.failure', label: 'Failed' },
  skipped: { key: 'review.ci.state.skipped', label: 'Skipped' },
  cancelled: { key: 'review.ci.state.cancelled', label: 'Cancelled' },
  unknown: { key: 'review.ci.state.unknown', label: 'Pending' },
};

/** Status icon of a check, workflow run, job or step (anything with a status and conclusion). */
export function CheckIcon({ check }: { check: Pick<CICheck, 'status' | 'conclusion'> }) {
  const { t } = useTranslation();
  const state = checkState(check);
  const a11y = {
    role: 'img',
    'aria-label': t(STATE_LABELS[state].key, STATE_LABELS[state].label),
    'aria-hidden': false,
    'data-check-state': state,
  } as const;
  switch (state) {
    case 'in_progress':
      return <Spinner size="sm" tone="pending" {...a11y} />;
    case 'queued':
      return <CircleDashed className="text-status-pending size-3.5 shrink-0" {...a11y} />;
    case 'success':
      return <Check className="text-status-success size-3.5 shrink-0" {...a11y} />;
    case 'failure':
      return <X className="text-status-error size-3.5 shrink-0" {...a11y} />;
    case 'skipped':
      return <CircleSlash className="text-muted-foreground size-3.5 shrink-0" {...a11y} />;
    case 'cancelled':
      return <CircleStop className="text-muted-foreground size-3.5 shrink-0" {...a11y} />;
    default:
      return <Clock className="text-status-pending size-3.5 shrink-0" {...a11y} />;
  }
}
