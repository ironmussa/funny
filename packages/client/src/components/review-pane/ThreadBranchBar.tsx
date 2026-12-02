import { BranchBadge } from '@/components/BranchBadge';
import { PRBadge } from '@/components/PRBadge';
import { cn } from '@/lib/utils';

export interface ThreadBranchBarProps {
  /** The open thread's current branch. */
  branch: string | undefined;
  /** The PR's project, so the PR chip opens funny's PR view. */
  projectId: string;
  /** The branch's pull request, or `null` when it has none. */
  pr: {
    prNumber: number;
    prUrl: string;
    prState: 'OPEN' | 'MERGED' | 'CLOSED';
  } | null;
}

/**
 * The selected thread's current branch and, when the branch has one, its pull
 * request. `inline` sits beside the Changes tab's select-all checkbox; without
 * it (no changed files, so no checkbox row) it is a line of its own.
 */
export function ThreadBranchBar({
  branch,
  projectId,
  pr,
  inline = false,
}: ThreadBranchBarProps & { inline?: boolean }) {
  if (!branch && !pr) return null;
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2 text-xs',
        !inline && 'border-sidebar-border border-b px-3 py-1.5',
      )}
      data-testid="thread-branch-bar"
    >
      {branch ? (
        <BranchBadge branch={branch} size="xs" data-testid="thread-branch-bar-branch" />
      ) : null}
      {pr ? (
        <PRBadge
          prNumber={pr.prNumber}
          prState={pr.prState}
          prUrl={pr.prUrl || undefined}
          projectId={projectId || undefined}
          data-testid="thread-branch-bar-pr"
        />
      ) : null}
    </div>
  );
}
