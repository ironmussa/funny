import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { PRBadge } from '@/components/PRBadge';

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
 * request: a line of its own above the Changes tab's search row.
 */
export function ThreadBranchBar({ branch, projectId, pr }: ThreadBranchBarProps) {
  const { t } = useTranslation();
  if (!branch && !pr) return null;
  return (
    <div
      className="border-sidebar-border flex min-w-0 items-center gap-2 border-b px-3 py-1.5 text-xs"
      data-testid="thread-branch-bar"
    >
      {branch ? (
        <>
          <span
            className="text-muted-foreground text-2xs shrink-0 font-medium tracking-wide uppercase"
            data-testid="thread-branch-bar-label"
          >
            {t('review.currentBranchLabel', 'Current branch')}
          </span>
          <BranchBadge branch={branch} size="xs" data-testid="thread-branch-bar-branch" />
        </>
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
