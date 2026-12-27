import type { GitStatusInfo, PRDetail, Thread } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { PRBadge } from '@/components/PRBadge';
import { LabelBadge } from '@/components/ui/label-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { usePRDetail, usePRPolling } from '@/data/pull-requests/hooks';
import type { PRState } from '@/lib/git-icons';
import { openGitHubItem } from '@/stores/github-item-viewer-store';

interface ThreadPrProps {
  thread: Thread;
  gitStatus: GitStatusInfo;
}

function detailState(detail: PRDetail): PRState {
  if (detail.merged) return 'MERGED';
  return detail.state === 'closed' ? 'CLOSED' : 'OPEN';
}

/**
 * The thread's pull request in its row's card: the title, which
 * opens it in funny's PR view, then its chip and the lines it changes. Nothing without one.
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
  /** The title or the chip opened the pull request in funny. */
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
        projectId={projectId}
        prNumber={prNumber}
        state={detail ? detailState(detail) : prState}
        detail={detail}
        url={url}
        onOpened={onOpened}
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

/** The PR chip and the lines it changes, as every list shows them. */
function PrFacts({
  threadId,
  projectId,
  prNumber,
  state,
  detail,
  url,
  onOpened,
}: Pick<PrSummaryProps, 'threadId' | 'projectId' | 'prNumber' | 'onOpened'> & {
  state: PRState;
  detail: ReturnType<typeof usePRDetail>['detail'];
  url?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <PRBadge
        prNumber={prNumber}
        prState={state}
        prUrl={url}
        projectId={projectId}
        onOpened={onOpened}
        data-testid={`thread-pr-chip-${threadId}`}
      />
      {/* The chip draws a draft as any open PR. */}
      {detail?.draft && state === 'OPEN' && (
        <LabelBadge tone="neutral">{t('review.pullRequests.draft', 'Draft')}</LabelBadge>
      )}
      {detail && (
        <DiffStats
          variant="pr"
          dirtyFileCount={detail.changed_files}
          linesAdded={detail.additions}
          linesDeleted={detail.deletions}
        />
      )}
    </div>
  );
}
