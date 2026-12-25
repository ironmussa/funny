import type { GitStatusInfo, PRDetail, Thread } from '@funny/shared';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { GitHubExternalLink } from '@/components/GitHubExternalLink';
import { prTooltipLabel } from '@/components/PRBadge';
import { badgeVariants } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { usePRDetail, usePRPolling } from '@/data/pull-requests/hooks';
import { PR_STATE_ICON, PR_STATE_TEXT_CLASS, type PRState } from '@/lib/git-icons';
import { parseGitHubPullRequestReference } from '@/lib/thread-title';
import { cn } from '@/lib/utils';
import { openGitHubItem } from '@/stores/github-item-viewer-store';

interface ThreadPrProps {
  thread: Thread;
  gitStatus: GitStatusInfo;
}

/**
 * The pull request of a compact thread row: its state's icon alone, in the
 * state's color. The row's card tells the rest (`ThreadPrSummary`).
 */
export function ThreadPrChip({ thread, gitStatus }: ThreadPrProps) {
  const { t } = useTranslation();
  const { prNumber, prState = 'OPEN' } = gitStatus;
  if (!prNumber) return null;
  const Icon = PR_STATE_ICON[prState];
  return (
    <span
      className={cn(
        badgeVariants({ variant: 'chip', size: 'stat-group' }),
        PR_STATE_TEXT_CLASS[prState],
      )}
      data-testid={`thread-pr-badge-${thread.id}`}
    >
      <Icon className="icon-xs" aria-hidden="true" />
      <span className="sr-only">{prTooltipLabel(t, prState, prNumber)}</span>
    </span>
  );
}

function detailState(detail: PRDetail): PRState {
  if (detail.merged) return 'MERGED';
  return detail.state === 'closed' ? 'CLOSED' : 'OPEN';
}

function stateLabel(t: TFunction, state: PRState, draft: boolean): string {
  if (state === 'MERGED') return t('review.pullRequests.merged');
  if (state === 'CLOSED') return t('review.pullRequests.closed');
  return draft ? t('review.pullRequests.draft') : t('review.pullRequests.open');
}

/**
 * The thread's pull request in its row's card: the title, which
 * opens it in funny's PR view, then its state, `owner/repo #n` and the lines it
 * changes. Nothing without one.
 */
export function ThreadPrSummary({
  thread,
  gitStatus,
  onOpened,
}: ThreadPrProps & { onOpened: () => void }) {
  if (!gitStatus.prNumber) return null;
  return (
    <PrSummary
      threadId={thread.id}
      projectId={thread.projectId || undefined}
      prNumber={gitStatus.prNumber}
      prState={gitStatus.prState ?? 'OPEN'}
      prUrl={gitStatus.prUrl}
      onOpened={onOpened}
    />
  );
}

interface PrSummaryProps {
  threadId: string;
  projectId?: string;
  prNumber: number;
  /** The state the thread's git status knows, until the detail answers. */
  prState: PRState;
  prUrl?: string;
  /** The title opened the pull request in funny. */
  onOpened: () => void;
}

function PrSummary({ threadId, projectId, prNumber, prState, prUrl, onOpened }: PrSummaryProps) {
  usePRPolling(projectId, prNumber, true);
  const { detail, loadingDetail } = usePRDetail(projectId, prNumber);
  const url = prUrl ?? detail?.html_url;

  return (
    // The title does not widen the card past `w-80`, but the summary fills a wider one.
    <div
      className="flex w-80 max-w-full min-w-full flex-col gap-1"
      data-testid={`thread-row-pr-${threadId}`}
    >
      {!detail && loadingDetail ? (
        <Skeleton className="h-4 w-full" />
      ) : (
        <PrTitle
          threadId={threadId}
          projectId={projectId}
          prNumber={prNumber}
          title={detail?.title ?? `PR #${prNumber}`}
          url={url}
          onOpened={onOpened}
        />
      )}
      <PrFacts
        threadId={threadId}
        prNumber={prNumber}
        state={detail ? detailState(detail) : prState}
        detail={detail}
        url={url}
      />
    </div>
  );
}

/** The title, which opens the pull request in funny when its project is known. */
function PrTitle({
  threadId,
  projectId,
  prNumber,
  title,
  url,
  onOpened,
}: Pick<PrSummaryProps, 'threadId' | 'projectId' | 'prNumber' | 'onOpened'> & {
  title: string;
  url?: string;
}) {
  if (!projectId) return <span className="line-clamp-2 font-medium">{title}</span>;
  return (
    <button
      type="button"
      className="line-clamp-2 rounded-sm text-left font-medium hover:underline"
      onClick={() => {
        openGitHubItem({ kind: 'pr', projectId, number: prNumber, url });
        onOpened();
      }}
      data-testid={`thread-pr-title-${threadId}`}
    >
      {title}
    </button>
  );
}

/** The state, `owner/repo #n`, the link to GitHub and the lines it changes. */
function PrFacts({
  threadId,
  prNumber,
  state,
  detail,
  url,
}: Pick<PrSummaryProps, 'threadId' | 'prNumber'> & {
  state: PRState;
  detail: ReturnType<typeof usePRDetail>['detail'];
  url?: string;
}) {
  const { t } = useTranslation();
  const repo = url ? parseGitHubPullRequestReference(url) : null;
  const Icon = PR_STATE_ICON[state];
  return (
    <div className="text-muted-foreground flex min-w-0 items-center gap-1.5">
      <span className={cn('flex shrink-0 items-center gap-1', PR_STATE_TEXT_CLASS[state])}>
        <Icon className="icon-xs" aria-hidden="true" />
        {stateLabel(t, state, detail?.draft ?? false)}
      </span>
      <span aria-hidden="true">·</span>
      <span className="truncate font-mono">
        {repo && `${repo.owner}/${repo.repo} `}#{prNumber}
      </span>
      {url && <GitHubExternalLink url={url} data-testid={`thread-pr-github-${threadId}`} />}
      {detail && (
        <span className="ml-auto shrink-0">
          <DiffStats bare linesAdded={detail.additions} linesDeleted={detail.deletions} />
        </span>
      )}
    </div>
  );
}
