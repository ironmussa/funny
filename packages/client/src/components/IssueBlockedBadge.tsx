import type { EnrichedGitHubIssue } from '@funny/shared';
import { CircleMinus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  GIT_STAT_CHIP_CLASS,
  GIT_STAT_ICON_CLASS,
  GitStatBadge,
} from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** Says that open issues block this one; nothing once they are closed, or it is. */
export function IssueBlockedBadge({ issue }: { issue: EnrichedGitHubIssue }) {
  const { t } = useTranslation();
  const count = issue.issue_dependencies_summary?.blocked_by ?? 0;
  if (issue.state !== 'open' || count <= 0) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <GitStatBadge data-testid={`issue-blocked-${issue.number}`}>
          <span className={cn(GIT_STAT_CHIP_CLASS, 'text-muted-foreground')}>
            <CircleMinus
              className={cn(GIT_STAT_ICON_CLASS, 'text-status-error')}
              aria-hidden="true"
            />
            {t('issues.blocked', 'Blocked')}
          </span>
        </GitStatBadge>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('issues.blockedBy', { count, defaultValue: 'Blocked by {{count}} open issues' })}
      </TooltipContent>
    </Tooltip>
  );
}
