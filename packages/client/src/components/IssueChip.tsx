import { CircleCheck, CircleDot, ExternalLink } from 'lucide-react';
import type { SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  GIT_STAT_CHIP_CLASS,
  GIT_STAT_ICON_CLASS,
  GitStatBadge,
} from '@/components/git/GitStatChip';
import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { openGitHubItem } from '@/stores/github-item-viewer-store';

/**
 * An issue number is a reference, not a state: muted, as on GitHub. Every git
 * color is taken (blue is unpushed commits, green/violet/red the PR states).
 */
const ISSUE_CHIP_COLOR_CLASS = 'text-muted-foreground';

const ISSUE_BUTTON_CLASS = cn(
  GIT_STAT_CHIP_CLASS,
  ISSUE_CHIP_COLOR_CLASS,
  'focus-visible:ring-ring rounded-sm hover:underline focus-visible:ring-1 focus-visible:outline-none',
);

/**
 * An issue's number as a chip, the one funny uses everywhere an issue is named
 * (the factory board, the Issues tab). Always muted, so it reads apart from a
 * PR chip beside it and from the unpushed-commits chip, whose colors are
 * states; the icon, in the issue's state color, says open or closed. A click
 * opens funny's issue view when `projectId` is given; otherwise it links
 * directly to GitHub.
 */
export function IssueChip({
  projectId,
  number,
  closed = false,
  githubUrl,
  showStateIcon = true,
  'data-testid': testId,
}: {
  projectId?: string;
  number: number;
  closed?: boolean;
  /** The issue on GitHub; without it, no arrow. */
  githubUrl: string | undefined;
  /** Off where the row already shows the issue's state. */
  showStateIcon?: boolean;
  'data-testid': string;
}) {
  const { t } = useTranslation();
  const label = t('factoryView.issueTitle', 'Issue #{{number}}', { number });
  const StateIcon = closed ? CircleCheck : CircleDot;
  const content = (
    <>
      {showStateIcon && (
        <StateIcon
          className={cn(GIT_STAT_ICON_CLASS, closed ? 'text-status-violet' : 'text-status-success')}
          aria-hidden="true"
          data-testid={`${testId}-icon-${closed ? 'closed' : 'open'}`}
        />
      )}
      <span className="font-mono">#{number}</span>
    </>
  );

  if (!projectId) {
    return (
      <GitStatBadge>
        <Tooltip>
          <TooltipTrigger asChild>
            {githubUrl ? (
              <a
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
                className={ISSUE_BUTTON_CLASS}
                data-testid={testId}
                aria-label={label}
              >
                {content}
                <ExternalLink className={GIT_STAT_ICON_CLASS} aria-hidden="true" />
              </a>
            ) : (
              <span className={cn(ISSUE_BUTTON_CLASS, 'cursor-default')} data-testid={testId}>
                {content}
              </span>
            )}
          </TooltipTrigger>
          <TooltipContent side="top">{label}</TooltipContent>
        </Tooltip>
      </GitStatBadge>
    );
  }

  const openInFunny = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    openGitHubItem({ kind: 'issue', projectId, number, url: githubUrl });
  };

  return (
    <GitStatBadge>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={openInFunny}
            onKeyDown={(event) => event.stopPropagation()}
            className={ISSUE_BUTTON_CLASS}
            data-testid={testId}
            aria-label={label}
          >
            {content}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
      {githubUrl && (
        <GitHubExternalLink
          url={githubUrl}
          iconClassName={GIT_STAT_ICON_CLASS}
          className={ISSUE_CHIP_COLOR_CLASS}
          data-testid={`${testId}-external`}
        />
      )}
    </GitStatBadge>
  );
}
