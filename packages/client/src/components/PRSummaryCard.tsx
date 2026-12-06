import type { CICheck } from '@funny/shared';
import { Check, CircleIcon, Clock, X } from 'lucide-react';

import { Spinner } from '@/components/ui/spinner';

export { MergeStatus, ReviewDecisionBadge } from '@/components/pull-requests/PRStatusBadges';

/** Status icon of a check, workflow run, job or step (anything with a status and conclusion). */
export function CheckIcon({ check }: { check: Pick<CICheck, 'status' | 'conclusion'> }) {
  if (check.status !== 'completed') {
    return <Spinner size="sm" tone="pending" />;
  }
  switch (check.conclusion) {
    case 'success':
    case 'neutral':
    case 'skipped':
      return <Check className="text-status-success size-3.5 shrink-0" />;
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
    case 'action_required':
      return <X className="text-status-error size-3.5 shrink-0" />;
    case 'cancelled':
      return <CircleIcon className="text-muted-foreground size-3.5 shrink-0" />;
    default:
      return <Clock className="text-status-pending size-3.5 shrink-0" />;
  }
}
