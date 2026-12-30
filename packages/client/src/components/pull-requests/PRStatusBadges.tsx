import { AlertCircle, Check, Clock, GitMerge, GitPullRequest } from 'lucide-react';

import { LabelBadge } from '@/components/ui/label-badge';

export function PRStateBadge({ draft }: { state: string; draft: boolean; merged: boolean }) {
  if (!draft) return null;
  return (
    <LabelBadge tone="neutral">
      <GitPullRequest className="size-2.5" />
      Draft
    </LabelBadge>
  );
}

export function ReviewDecisionBadge({ decision }: { decision: string | null }) {
  if (!decision) return null;
  switch (decision) {
    case 'APPROVED':
      return (
        <LabelBadge tone="success">
          <Check className="size-2.5" />
          Approved
        </LabelBadge>
      );
    case 'CHANGES_REQUESTED':
      return (
        <LabelBadge tone="danger">
          <AlertCircle className="size-2.5" />
          Changes requested
        </LabelBadge>
      );
    case 'REVIEW_REQUIRED':
      return (
        <LabelBadge tone="warning">
          <Clock className="size-2.5" />
          Review required
        </LabelBadge>
      );
    case 'REVIEW_REQUESTED':
      return (
        <LabelBadge tone="warning">
          <Clock className="size-2.5" />
          Review requested
        </LabelBadge>
      );
    default:
      return null;
  }
}

export function MergeStatus({ mergeable, merged }: { mergeable: string; merged: boolean }) {
  if (merged) return null;
  switch (mergeable) {
    case 'mergeable':
      return (
        <LabelBadge tone="success">
          <GitMerge className="size-2.5" />
          Ready to merge
        </LabelBadge>
      );
    case 'conflicting':
      return (
        <LabelBadge tone="danger">
          <AlertCircle className="size-2.5" />
          Merge conflicts
        </LabelBadge>
      );
    default:
      return null;
  }
}
