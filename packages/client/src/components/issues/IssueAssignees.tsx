import type { EnrichedGitHubIssue } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { githubProfileUrl } from '@/components/AuthorBadge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { WithTooltip } from '@/components/ui/tooltip';
import { useCachedAvatar } from '@/lib/avatar-cache';

type Assignee = NonNullable<EnrichedGitHubIssue['assignees']>[number];

/** Avatars shown before the rest become a "+N". */
const MAX_SHOWN = 3;

function AssigneeAvatar({ issueNumber, user }: { issueNumber: number; user: Assignee }) {
  const { t } = useTranslation();
  const url = useCachedAvatar(user.avatar_url);
  const label = t('issues.assignedTo', 'Assigned to {{names}}', { names: user.login });
  return (
    <WithTooltip label={label}>
      <a
        href={githubProfileUrl(user.login)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label}
        className="ring-background rounded-full ring-2"
        data-testid={`issue-assignee-${issueNumber}-${user.login}`}
      >
        <Avatar className="size-7">
          {url && <AvatarImage src={url} alt="" />}
          <AvatarFallback name={user.login} textSize="xs">
            {user.login.charAt(0).toUpperCase()}
          </AvatarFallback>
        </Avatar>
      </a>
    </WithTooltip>
  );
}

/**
 * Who the issue is assigned to, at the right end of its row. Larger than the author's
 * avatar in the row's metadata, so the person in charge is not taken for who opened it.
 */
export function IssueAssignees({ issue }: { issue: EnrichedGitHubIssue }) {
  const { t } = useTranslation();
  const assignees = issue.assignees ?? [];
  if (assignees.length === 0) return null;
  const rest = assignees.slice(MAX_SHOWN);
  const restNames = rest.map((user) => user.login).join(', ');
  return (
    <div
      className="flex shrink-0 items-center -space-x-2 self-center"
      data-testid={`issue-assignees-${issue.number}`}
    >
      {assignees.slice(0, MAX_SHOWN).map((user) => (
        <AssigneeAvatar key={user.login} issueNumber={issue.number} user={user} />
      ))}
      {rest.length > 0 && (
        <WithTooltip label={t('issues.assignedTo', 'Assigned to {{names}}', { names: restNames })}>
          <span className="bg-muted text-muted-foreground ring-background flex size-7 items-center justify-center rounded-full text-xs ring-2">
            +{rest.length}
          </span>
        </WithTooltip>
      )}
    </div>
  );
}
