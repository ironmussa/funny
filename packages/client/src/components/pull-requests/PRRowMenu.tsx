import { ExternalLink, SquarePen } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ListRowMenu } from '@/components/ListRowMenu';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

interface PRRowMenuProps {
  prNumber: number;
  /** The pull request on GitHub. */
  url?: string | null;
  branch?: string | null;
  /** The row's date: the ⋮ takes its place on hover (`ListRowMenu`). */
  time?: ReactNode;
  onCreateThread: (branch: string) => void;
}

/**
 * The pull request row's ⋮ menu: start a thread on its head branch (absent
 * when the PR has no branch) and open it on GitHub. With a `time`, the menu
 * swaps with the row's last update on hover, as in the other review-pane lists.
 */
export function PRRowMenu({ prNumber, url, branch, time, onCreateThread }: PRRowMenuProps) {
  const { t } = useTranslation();
  if (!branch && !url) {
    return time === undefined ? null : (
      <span className="text-muted-foreground text-2xs min-w-10 shrink-0 tabular-nums">{time}</span>
    );
  }
  return (
    <ListRowMenu testId={`pr-menu-${prNumber}`} time={time}>
      {branch && (
        <DropdownMenuItem
          onClick={() => onCreateThread(branch)}
          data-testid={`pr-create-thread-${prNumber}`}
        >
          <SquarePen />
          {t('review.pullRequests.createThreadFromBranch', 'New thread from branch')}
        </DropdownMenuItem>
      )}
      {url && (
        <DropdownMenuItem
          onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
          data-testid={`pr-open-github-${prNumber}`}
        >
          <ExternalLink />
          {t('review.ci.openOnGithub', 'Open PR on GitHub')}
        </DropdownMenuItem>
      )}
    </ListRowMenu>
  );
}
