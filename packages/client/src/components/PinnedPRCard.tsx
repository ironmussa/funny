import type { GitHubPR } from '@funny/shared';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { TimelineContext } from '@/components/issue-detail/IssueTimeline';
import { buildPRTimeline } from '@/components/pinned-pr-card/pr-timeline-model';
import { PRCardSummary } from '@/components/pinned-pr-card/PRCardSummary';
import { PRCommentComposer } from '@/components/pinned-pr-card/PRCommentComposer';
import { PRTimeline } from '@/components/pinned-pr-card/PRTimeline';
import {
  usePRCommentActions,
  usePRThreadActions,
} from '@/components/pinned-pr-card/use-pr-comment-actions';
import {
  useNewPRComment,
  usePRConversation,
  usePRMerge,
} from '@/components/pinned-pr-card/use-pr-conversation';
import { Spinner } from '@/components/ui/spinner';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { githubRepoBaseUrl } from '@/lib/github-issue-refs';
import { githubRepoOfUrl } from '@/stores/github-item-viewer-store';

interface PinnedPRCardProps {
  pr: GitHubPR;
  projectId: string;
  currentUserLogin?: string;
  /** Called after a successful merge so the parent can refresh the PR list. */
  onMerged?: (prNumber: number) => void;
  onCreateThreadForBranch?: (branch: string) => void;
  /**
   * Hide the title / meta / actions line, for a host that already shows them
   * (the PR detail dialog's header). The description and the conversation stay.
   */
  hideSummary?: boolean;
}

// ── Main component ──

export function PinnedPRCard({
  pr,
  projectId,
  currentUserLogin,
  onMerged,
  onCreateThreadForBranch,
  hideSummary = false,
}: PinnedPRCardProps) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const { threads, setThreads, events, conversation, setConversation, loading, error, setError } =
    usePRConversation(projectId, pr.number);
  const { merging, merged, handleMerge } = usePRMerge({
    projectId,
    prNumber: pr.number,
    onMerged,
    setError,
  });
  const threadActions = usePRThreadActions({
    projectId,
    prNumber: pr.number,
    setThreads,
    setError,
  });
  const { newComment, setNewComment, posting, handleNewComment } = useNewPRComment({
    projectId,
    prNumber: pr.number,
    setConversation,
    setError,
  });
  const commentActions = usePRCommentActions({
    projectId,
    setConversation,
    setThreads,
    setError,
  });

  const entries = useMemo(
    () =>
      buildPRTimeline({
        events,
        comments: conversation?.comments ?? [],
        reviews: conversation?.reviews ?? [],
        threads,
      }),
    [events, conversation, threads],
  );

  const repoUrl = githubRepoBaseUrl(pr.html_url);
  const ctx: TimelineContext = {
    now,
    projectId,
    repo: githubRepoOfUrl(repoUrl ?? undefined),
    repoUrl,
  };

  const isMerged = merged || !!pr.merged_at;
  const canMerge = pr.state === 'open' && !pr.draft && !isMerged;

  return (
    <div
      className="border-sidebar-border bg-sidebar-accent/10 flex flex-col gap-3 border-b p-3"
      data-testid={`pinned-pr-card-${pr.number}`}
    >
      {!hideSummary && (
        <PRCardSummary
          pr={pr}
          projectId={projectId}
          now={now}
          isMerged={isMerged}
          canMerge={canMerge}
          merging={merging}
          handleMerge={handleMerge}
          onCreateThreadForBranch={onCreateThreadForBranch}
        />
      )}

      {error && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-md border p-2 text-xs">
          {error}
        </div>
      )}

      <PRTimeline
        pr={pr}
        entries={loading ? [] : entries}
        ctx={ctx}
        currentUserLogin={currentUserLogin}
        commentActions={commentActions}
        threadActions={threadActions}
        footer={
          loading ? (
            <li className="text-muted-foreground flex items-center gap-1.5 pl-8 text-xs">
              <Spinner size="xs" />
              {t('review.pullRequests.loadingConversation', 'Loading conversation…')}
            </li>
          ) : (
            conversation && (
              <PRCommentComposer
                value={newComment}
                onChange={setNewComment}
                onSubmit={() => void handleNewComment()}
                posting={posting}
                currentUserLogin={currentUserLogin}
                repoUrl={repoUrl}
              />
            )
          )
        }
      />
    </div>
  );
}
