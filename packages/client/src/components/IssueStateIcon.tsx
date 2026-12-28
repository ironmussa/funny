import type { GitHubIssue } from '@funny/shared';
import { CircleCheck, CircleDot, CircleSlash } from 'lucide-react';

import { cn } from '@/lib/utils';

type IssueWithState = Pick<GitHubIssue, 'state' | 'status'>;

/** An open issue someone is working on: a ring with an arc inside, as GitHub draws it. */
function CircleStarted({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
      data-testid="issue-state-started"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 7a5 5 0 1 1-5 5" />
    </svg>
  );
}

/**
 * An issue's state as GitHub shows it: open (green dot), open and started
 * (green ring), closed as done (violet check) or closed without the work
 * (gray slash). GitHub may add status categories: an unknown one looks like
 * the plain open or closed issue.
 */
export function IssueStateIcon({
  issue,
  className,
}: {
  issue: IssueWithState;
  className?: string;
}) {
  const category = issue.status?.category;
  if (issue.state === 'open') {
    const openClass = cn(className, 'text-status-success');
    return category === 'started' ? (
      <CircleStarted className={openClass} />
    ) : (
      <CircleDot className={openClass} data-testid="issue-state-open" />
    );
  }
  return category === 'not_planned' || category === 'duplicate' ? (
    <CircleSlash
      className={cn(className, 'text-muted-foreground')}
      data-testid="issue-state-not-planned"
    />
  ) : (
    <CircleCheck className={cn(className, 'text-status-violet')} data-testid="issue-state-closed" />
  );
}
