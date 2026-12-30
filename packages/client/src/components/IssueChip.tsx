import { CircleCheck, CircleDot, ExternalLink } from 'lucide-react';
import type { SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  GIT_STAT_CHIP_CLASS,
  GIT_STAT_ICON_CLASS,
  GitStatBadge,
  INVERSE_CHIP_TEXT_CLASS,
} from '@/components/git/GitStatChip';
import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { keepKeysInside } from '@/lib/keep-keys-inside';
import { cn } from '@/lib/utils';
import { openGitHubItem } from '@/stores/github-item-viewer-store';

/**
 * An issue number is a reference, not a state: muted, as on GitHub. Every git
 * color is taken (blue is unpushed commits, green/violet/red the PR states).
 */
const ISSUE_CHIP_COLOR_CLASS = 'text-muted-foreground';

const ISSUE_BUTTON_CLASS = cn(GIT_STAT_CHIP_CLASS, 'chip-control hover:underline');

/** The state icon's color; on an inverted surface it takes the chip's text color. */
function stateIconColor(closed: boolean, inverse: boolean): string {
  if (inverse) return '';
  return closed ? 'text-status-violet' : 'text-status-success';
}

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
  inverse = false,
  'data-testid': testId,
}: {
  projectId?: string;
  number: number;
  closed?: boolean;
  /** The issue on GitHub; without it, no arrow. */
  githubUrl: string | undefined;
  /** Off where the row already shows the issue's state. */
  showStateIcon?: boolean;
  /** On an inverted surface (the user's message card). */
  inverse?: boolean;
  'data-testid': string;
}) {
  const { t } = useTranslation();
  const label = t('factoryView.issueTitle', 'Issue #{{number}}', { number });
  const colorClass = inverse ? INVERSE_CHIP_TEXT_CLASS : ISSUE_CHIP_COLOR_CLASS;
  const buttonClass = cn(ISSUE_BUTTON_CLASS, colorClass);
  const StateIcon = closed ? CircleCheck : CircleDot;
  const content = (
    <>
      {showStateIcon && (
        <StateIcon
          className={cn(GIT_STAT_ICON_CLASS, stateIconColor(closed, inverse))}
          aria-hidden="true"
          data-testid={`${testId}-icon-${closed ? 'closed' : 'open'}`}
        />
      )}
      <span className="font-mono">#{number}</span>
    </>
  );

  if (!projectId) {
    return (
      <GitStatBadge inverse={inverse}>
        <Tooltip>
          <TooltipTrigger asChild>
            {githubUrl ? (
              <a
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => event.stopPropagation()}
                onKeyDown={keepKeysInside}
                className={buttonClass}
                data-chip-main=""
                data-testid={testId}
                aria-label={label}
              >
                {content}
                <ExternalLink className={GIT_STAT_ICON_CLASS} aria-hidden="true" />
              </a>
            ) : (
              <span className={cn(buttonClass, 'cursor-default')} data-testid={testId}>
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
    <GitStatBadge inverse={inverse}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={openInFunny}
            onKeyDown={keepKeysInside}
            className={buttonClass}
            data-chip-main=""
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
          className={colorClass}
          data-testid={`${testId}-external`}
        />
      )}
    </GitStatBadge>
  );
}
