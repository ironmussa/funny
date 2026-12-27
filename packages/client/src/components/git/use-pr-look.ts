import type { MergeQueueEntry } from '@funny/shared';
import type { TFunction } from 'i18next';
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useQueuedPullRequest } from '@/data/merge-queue/hooks';
import { PR_QUEUED_ICON, PR_STATE_ICON, PR_STATE_TEXT_CLASS, type PRState } from '@/lib/git-icons';
import { ENTRY_STATE_LABELS, etaLabel } from '@/lib/merge-queue';

interface PrLookInput {
  /** Without a project the merge queue is unknown: the PR shows its state alone. */
  projectId?: string;
  prNumber?: number;
  prState: PRState;
  prUrl?: string;
}

interface PrLook {
  /** What the PR is drawn as: its state, or QUEUED while it is in the merge queue. */
  state: PRState | 'QUEUED';
  icon: LucideIcon;
  textClass: string;
  /** The PR in words, for a tooltip or a screen reader. */
  tooltip: string;
  /** Its place in the merge queue; undefined when it is not queued. */
  entry: MergeQueueEntry | undefined;
}

function stateTooltip(t: TFunction, prState: PRState, number: number): string {
  if (prState === 'OPEN') return t('thread.prOpen', { number, defaultValue: `PR #${number}` });
  if (prState === 'MERGED') {
    return t('thread.prMerged', { number, defaultValue: `PR #${number} (merged)` });
  }
  return t('thread.prClosed', { number, defaultValue: `PR #${number} (closed)` });
}

/** `PR #12 in the merge queue, position 2 · Awaiting checks · merges in ~6m` */
function queuedTooltip(t: TFunction, entry: MergeQueueEntry): string {
  const { number } = entry.pr;
  const { position } = entry;
  const label = ENTRY_STATE_LABELS[entry.state];
  const eta = etaLabel(entry.estimatedSecondsToMerge);
  return [
    t('thread.prQueued', {
      number,
      position,
      defaultValue: `PR #${number} in the merge queue, position ${position}`,
    }),
    t(label.key, label.fallback),
    eta && t('review.mergeQueue.eta', { eta, defaultValue: 'merges in {{eta}}' }),
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * How a pull request looks wherever it is shown (chip, compact row icon, row
 * card): icon, color and words by its state, and as queued while an open one
 * waits in GitHub's merge queue.
 */
export function usePrLook({ projectId, prNumber = 0, prState, prUrl }: PrLookInput): PrLook {
  const { t } = useTranslation();
  const entry = useQueuedPullRequest(prState === 'OPEN' ? projectId : undefined, prNumber, prUrl);
  if (!entry) {
    return {
      state: prState,
      icon: PR_STATE_ICON[prState],
      textClass: PR_STATE_TEXT_CLASS[prState],
      tooltip: stateTooltip(t, prState, prNumber),
      entry,
    };
  }
  return {
    state: 'QUEUED',
    icon: PR_QUEUED_ICON,
    textClass: entry.state === 'unmergeable' ? 'text-status-error' : 'text-status-warning',
    tooltip: queuedTooltip(t, entry),
    entry,
  };
}
