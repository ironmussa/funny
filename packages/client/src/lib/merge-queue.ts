import type {
  CICheck,
  MergeQueueCheck,
  MergeQueueChecksState,
  MergeQueueEntryState,
} from '@funny/shared';

import type { LabelBadgeTone } from '@/components/ui/label-badge';

/** Pure helpers for GitHub's merge queue: the workbench's tool and the PR chips. */

/** A queue check's one state as the status + conclusion `CheckIcon` draws. */
export function queueCheckIcon(
  check: Pick<MergeQueueCheck, 'state'>,
): Pick<CICheck, 'status' | 'conclusion'> {
  switch (check.state) {
    case 'pending':
    case 'expected':
      return { status: 'in_progress', conclusion: null };
    case 'error':
      return { status: 'completed', conclusion: 'failure' };
    default:
      // SAFETY: the other states are GitHub's check conclusions, lower-cased.
      return { status: 'completed', conclusion: check.state as CICheck['conclusion'] };
  }
}

/** The entry's combined checks as the icon above the check list. */
export function rollupIcon(state: MergeQueueChecksState): Pick<CICheck, 'status' | 'conclusion'> {
  if (state === null) return { status: 'queued', conclusion: null };
  return queueCheckIcon({ state });
}

export const ENTRY_STATE_LABELS: Record<MergeQueueEntryState, { key: string; fallback: string }> = {
  queued: { key: 'review.mergeQueue.state.queued', fallback: 'Queued' },
  awaiting_checks: { key: 'review.mergeQueue.state.awaitingChecks', fallback: 'Awaiting checks' },
  mergeable: { key: 'review.mergeQueue.state.mergeable', fallback: 'Ready to merge' },
  unmergeable: { key: 'review.mergeQueue.state.unmergeable', fallback: 'Cannot merge' },
  locked: { key: 'review.mergeQueue.state.locked', fallback: 'Merging' },
};

export const ENTRY_STATE_TONES: Record<MergeQueueEntryState, LabelBadgeTone> = {
  queued: 'neutral',
  awaiting_checks: 'info',
  mergeable: 'success',
  unmergeable: 'danger',
  locked: 'warning',
};

/** `~1h 5m`, `~12m`, `<1m` for GitHub's estimated seconds to merge; null without one. */
export function etaLabel(seconds: number | null): string | null {
  if (seconds === null || seconds < 0) return null;
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return '<1m';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `~${h}h ${m}m` : `~${m}m`;
}

/** Counts of the entry's checks: passed, failed, still running. */
export interface QueueCheckCounts {
  passed: number;
  failed: number;
  pending: number;
}

export function checkCounts(checks: readonly MergeQueueCheck[]): QueueCheckCounts {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  for (const check of checks) {
    const icon = queueCheckIcon(check);
    if (icon.status !== 'completed') pending++;
    else if (
      ['failure', 'timed_out', 'startup_failure', 'action_required', 'cancelled'].includes(
        icon.conclusion ?? '',
      )
    )
      failed++;
    else passed++;
  }
  return { passed, failed, pending };
}
