import type { TFunction } from 'i18next';
import { ExternalLink } from 'lucide-react';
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
import { PR_STATE_ICON, PR_STATE_TEXT_CLASS, type PRState } from '@/lib/git-icons';
import { cn } from '@/lib/utils';
import { openGitHubItem } from '@/stores/github-item-viewer-store';

export interface PRBadgeProps {
  prNumber: number;
  prState?: PRState;
  prUrl?: string;
  /**
   * The project whose repository holds the PR. With it, a click opens funny's
   * PR view and an external link icon beside the number goes to GitHub; without
   * it (no project: a scratch thread, a PR of another repository) the number is
   * the GitHub link itself.
   */
  projectId?: string;
  /**
   * "chip" (the default, and the one look of a PR everywhere: lists, cards,
   * history, factory) puts the PR in the stock shadcn badge the git stat chips
   * use (`GitStatBadge`). "plain" drops that badge, for a PR inside a chip group
   * that already draws it (`GitStatsChip`).
   */
  variant?: 'chip' | 'plain';
  /**
   * The GitHub arrow inside a PR without a project (on by default when there
   * is a URL). A PR of a project always shows its arrow, a separate link.
   */
  showExternalIcon?: boolean;
  /** On an inverted surface (the user's message card), where the state color does not read. */
  inverse?: boolean;
  /** A click opened funny's PR view: what holds the chip can close. */
  onOpened?: () => void;
  className?: string;
  'data-testid'?: string;
}

/** The PR's state icon and `#number` in the state color, laid out as a git stat chip. */
const PR_TEXT_CLASS = 'focus-ring-outset rounded-sm hover:underline';

export function prTooltipLabel(t: TFunction, prState: PRState, prNumber: number): string {
  if (prState === 'OPEN') {
    return t('thread.prOpen', { number: prNumber, defaultValue: `PR #${prNumber}` });
  }
  if (prState === 'MERGED') {
    return t('thread.prMerged', { number: prNumber, defaultValue: `PR #${prNumber} (merged)` });
  }
  return t('thread.prClosed', { number: prNumber, defaultValue: `PR #${prNumber} (closed)` });
}

/**
 * The one PR chip: state icon, monospace `#number` and the GitHub arrow, in
 * the PR state's color. A click opens funny's PR view when the PR belongs to a
 * project, and GitHub otherwise. State is also in the tooltip.
 */
export function PRBadge({ variant = 'chip', className, ...props }: PRBadgeProps) {
  if (variant === 'plain') return <PRBadgeBody className={className} {...props} />;
  return (
    <GitStatBadge className={className} inverse={props.inverse}>
      <PRBadgeBody {...props} />
    </GitStatBadge>
  );
}

function PRBadgeBody({
  prNumber,
  prState = 'OPEN',
  prUrl,
  projectId,
  showExternalIcon = !!prUrl,
  inverse = false,
  onOpened,
  className,
  'data-testid': testId,
}: Omit<PRBadgeProps, 'variant'>) {
  const { t } = useTranslation();
  const tooltipLabel = prTooltipLabel(t, prState, prNumber);
  const StateIcon = PR_STATE_ICON[prState];
  const stateText = inverse ? INVERSE_CHIP_TEXT_CLASS : PR_STATE_TEXT_CLASS[prState];
  const content = (
    <>
      <StateIcon
        className={GIT_STAT_ICON_CLASS}
        aria-hidden="true"
        data-testid={testId ? `${testId}-icon-${prState}` : undefined}
      />
      <span className="font-mono">#{prNumber}</span>
    </>
  );

  if (projectId) {
    const openInFunny = (event: SyntheticEvent) => {
      event.preventDefault();
      event.stopPropagation();
      openGitHubItem({ kind: 'pr', projectId, number: prNumber, url: prUrl });
      onOpened?.();
    };
    return (
      <span className={cn('inline-flex shrink-0 items-center gap-0.5', className)}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={openInFunny}
              onKeyDown={(e) => e.stopPropagation()}
              className={cn(GIT_STAT_CHIP_CLASS, PR_TEXT_CLASS, stateText)}
              data-testid={testId}
              aria-label={tooltipLabel}
            >
              {content}
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">{tooltipLabel}</TooltipContent>
        </Tooltip>
        {prUrl && (
          <GitHubExternalLink
            url={prUrl}
            iconClassName={GIT_STAT_ICON_CLASS}
            className={stateText}
            data-testid={testId ? `${testId}-external` : undefined}
          />
        )}
      </span>
    );
  }

  const badgeClassName = cn(
    GIT_STAT_CHIP_CLASS,
    PR_TEXT_CLASS,
    stateText,
    !prUrl && 'cursor-default',
    className,
  );
  const body = (
    <>
      {content}
      {showExternalIcon ? (
        <ExternalLink className={GIT_STAT_ICON_CLASS} aria-hidden="true" />
      ) : null}
    </>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {prUrl ? (
          <a
            href={prUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className={badgeClassName}
            data-testid={testId}
            aria-label={tooltipLabel}
          >
            {body}
          </a>
        ) : (
          <span className={badgeClassName} data-testid={testId}>
            {body}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent side="top">{tooltipLabel}</TooltipContent>
    </Tooltip>
  );
}
