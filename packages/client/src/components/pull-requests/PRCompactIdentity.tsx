import type { PRCommit } from '@funny/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { AuthorBadge } from '@/components/AuthorBadge';
import { DiffStats } from '@/components/DiffStats';
import { PRBadge } from '@/components/PRBadge';
import { LabelBadge } from '@/components/ui/label-badge';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { cn } from '@/lib/utils';

import { getLastCommitAuthor } from './last-commit-author';
import { PRMergeLine } from './PRMergeLine';
import { MergeStatus, PRStateBadge, ReviewDecisionBadge } from './PRStatusBadges';
import { timeAgo } from './time-ago';

type PRCompactState = 'OPEN' | 'MERGED' | 'CLOSED';

interface PRCompactIdentityPR {
  number: number;
  title?: string;
  state?: 'open' | 'closed';
  draft?: boolean;
  merged?: boolean;
  merged_at?: string | null;
  html_url?: string;
  updated_at?: string;
  user?: { login: string; avatar_url?: string } | null;
  head?: { ref: string };
  base?: { ref: string };
  commits?: number;
  last_commit?: PRCommit | null;
  mergeable_state?: string;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  review_decision?: string | null;
}

interface PRCompactIdentityProps {
  pr: PRCompactIdentityPR;
  /** The PR's project: its number chip opens funny's PR view (GitHub from the icon beside it). */
  projectId?: string;
  fallbackState?: PRCompactState;
  fallbackTitle?: string;
  onTitleClick?: () => void;
  titleExtra?: ReactNode;
  contentAfterMerge?: ReactNode;
  /** Show the "<author> wants to merge N commits into <base> from <head>" line, followed by the diff stats and the status. */
  showMergeLine?: boolean;
  /** Show "Updated <time>" in the meta line (the PR list shows it in the row's ⋮ slot instead). */
  showUpdated?: boolean;
  /** Show the diff stats (files changed, lines added and deleted). */
  showStats?: boolean;
  showDraftBadge?: boolean;
  showStateBadge?: boolean;
  stats?: {
    additions: number;
    deletions: number;
    changedFiles: number;
  } | null;
  reviewDecision?: string | null;
  mergeableState?: string | null;
  statusExtra?: ReactNode;
  className?: string;
  numberTestId?: string;
  titleTestId?: string;
  mergeLineTestId?: string;
  metaTestId?: string;
  statusTestId?: string;
}

function resolvePRState(pr: PRCompactIdentityPR, fallbackState: PRCompactState): PRCompactState {
  if (pr.merged || pr.merged_at) return 'MERGED';
  if (pr.state === 'closed') return 'CLOSED';
  return fallbackState;
}

/** True for a number value. */
function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

export function PRCompactIdentity({
  pr,
  projectId,
  fallbackState = 'OPEN',
  fallbackTitle = 'Pull request',
  onTitleClick,
  titleExtra,
  contentAfterMerge,
  showMergeLine = true,
  showUpdated = true,
  showStats = true,
  showDraftBadge = false,
  showStateBadge = false,
  stats,
  reviewDecision,
  mergeableState,
  statusExtra,
  className,
  numberTestId,
  titleTestId,
  mergeLineTestId,
  metaTestId,
  statusTestId,
}: PRCompactIdentityProps) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const title = pr.title ?? fallbackTitle;
  const lastCommitAuthor = getLastCommitAuthor(pr);
  const resolvedState = resolvePRState(pr, fallbackState);
  const shouldShowStateBadge = showStateBadge && !!pr.draft;
  const mergeLinePr =
    showMergeLine && pr.head && pr.base
      ? {
          number: pr.number,
          html_url: pr.html_url,
          user: pr.user ?? null,
          head: { ref: pr.head.ref },
          base: { ref: pr.base.ref },
          commits: pr.commits,
        }
      : null;
  const updatedAt = showUpdated ? pr.updated_at : undefined;
  const hasMeta = !!updatedAt || !!lastCommitAuthor || (showDraftBadge && !!pr.draft);
  const effectiveStats = !showStats
    ? null
    : (stats ??
      (isNumber(pr.additions) && isNumber(pr.deletions) && isNumber(pr.changed_files)
        ? {
            additions: pr.additions,
            deletions: pr.deletions,
            changedFiles: pr.changed_files,
          }
        : null));
  const effectiveReviewDecision = reviewDecision ?? pr.review_decision ?? null;
  const effectiveMergeableState = mergeableState ?? pr.mergeable_state ?? null;
  const isMerged = resolvedState === 'MERGED';
  const showMergeStatus =
    !isMerged &&
    (effectiveMergeableState === 'mergeable' || effectiveMergeableState === 'conflicting');

  const status =
    shouldShowStateBadge ||
    effectiveStats ||
    effectiveReviewDecision ||
    showMergeStatus ||
    statusExtra ? (
      <div className="flex flex-wrap items-center gap-2" data-testid={statusTestId}>
        {shouldShowStateBadge ? (
          <PRStateBadge
            state={resolvedState === 'CLOSED' ? 'closed' : 'open'}
            draft={!!pr.draft}
            merged={resolvedState === 'MERGED'}
          />
        ) : null}
        {effectiveStats ? (
          <DiffStats
            linesAdded={effectiveStats.additions}
            linesDeleted={effectiveStats.deletions}
            dirtyFileCount={effectiveStats.changedFiles}
            variant="pr"
            tooltips
          />
        ) : null}
        {effectiveReviewDecision ? (
          <ReviewDecisionBadge decision={effectiveReviewDecision} />
        ) : null}
        {showMergeStatus ? (
          <MergeStatus mergeable={effectiveMergeableState} merged={isMerged} />
        ) : null}
        {statusExtra}
      </div>
    ) : null;

  return (
    <div className={cn('flex min-w-0 flex-1 flex-col gap-1', className)}>
      <div className="flex items-start gap-2">
        <PRBadge
          prNumber={pr.number}
          prState={resolvedState}
          prUrl={pr.html_url}
          projectId={projectId}
          className="mt-0.5"
          data-testid={numberTestId}
        />
        <div className="min-w-0 flex-1 text-sm leading-5 break-words">
          {onTitleClick ? (
            <button
              type="button"
              onClick={onTitleClick}
              className="focus-ring-outset text-foreground min-w-0 text-left hover:underline"
              data-testid={titleTestId}
            >
              {title}
            </button>
          ) : (
            <span
              className={pr.title ? 'text-foreground' : 'text-muted-foreground'}
              data-testid={titleTestId}
            >
              {title}
            </span>
          )}
        </div>
        {titleExtra}
      </div>

      {mergeLinePr ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <PRMergeLine pr={mergeLinePr} showDiffLink={false} data-testid={mergeLineTestId} />
          {status}
        </div>
      ) : null}

      {contentAfterMerge}

      {hasMeta ? (
        <div
          className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
          data-testid={metaTestId}
        >
          {updatedAt ? (
            <span>
              {t('review.pullRequests.updated', 'Updated')} {timeAgo(updatedAt, now)}
            </span>
          ) : null}
          {lastCommitAuthor ? (
            <>
              {updatedAt ? <span>&middot;</span> : null}
              <span>{t('review.pullRequests.lastCommitBy', 'Last commit by')}</span>
              <AuthorBadge
                name={lastCommitAuthor.name}
                avatarUrl={lastCommitAuthor.avatarUrl}
                githubLogin={lastCommitAuthor.login}
                size="xs"
              />
            </>
          ) : null}
          {showDraftBadge && pr.draft ? (
            <>
              {updatedAt || lastCommitAuthor ? <span>&middot;</span> : null}
              <LabelBadge tone="neutral">{t('review.pullRequests.draft', 'Draft')}</LabelBadge>
            </>
          ) : null}
        </div>
      ) : null}

      {mergeLinePr ? null : status}
    </div>
  );
}
