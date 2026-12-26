import type { EnrichedGitHubIssue } from '@funny/shared';
import { CircleCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  GIT_STAT_CHIP_CLASS,
  GIT_STAT_ICON_CLASS,
  GitStatBadge,
} from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const SIZE = 16;
const STROKE = 2.5;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** The closed fraction as a ring, as GitHub draws it. */
function ProgressRing({ fraction }: { fraction: number }) {
  const circle = { cx: SIZE / 2, cy: SIZE / 2, r: RADIUS, fill: 'none', strokeWidth: STROKE };
  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={cn(GIT_STAT_ICON_CLASS, 'shrink-0 -rotate-90')}
      aria-hidden="true"
    >
      <circle {...circle} className="stroke-muted-foreground/40" />
      {fraction > 0 && (
        <circle
          {...circle}
          strokeDasharray={`${fraction * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
          className="stroke-git-icon-merged"
        />
      )}
    </svg>
  );
}

/** How many of the issue's sub-issues are closed; nothing when it has none. */
export function SubIssuesBadge({ issue }: { issue: EnrichedGitHubIssue }) {
  const { t } = useTranslation();
  const summary = issue.sub_issues_summary;
  if (!summary || summary.total <= 0) return null;
  const { completed, total } = summary;
  const label = t('issues.subIssues', '{{completed}} of {{total}} sub-issues closed', {
    completed,
    total,
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <GitStatBadge data-testid={`issue-sub-issues-${issue.number}`}>
          <span className={cn(GIT_STAT_CHIP_CLASS, 'text-muted-foreground')}>
            {completed >= total ? (
              <CircleCheck
                className={cn(GIT_STAT_ICON_CLASS, 'text-git-icon-merged')}
                aria-hidden="true"
              />
            ) : (
              <ProgressRing fraction={completed / total} />
            )}
            <span className="font-mono" aria-hidden="true">
              {completed}/{total}
            </span>
            <span className="sr-only">{label}</span>
          </span>
        </GitStatBadge>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}
