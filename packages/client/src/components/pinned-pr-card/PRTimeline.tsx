import type {
  GitHubPR,
  IssueTimelineEvent,
  PRReview,
  PRReviewThread,
  PRTimelineEvent,
  PRTimelineReviewer,
} from '@funny/shared';
import type { TFunction } from 'i18next';
import {
  Check,
  Eye,
  EyeOff,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequestDraft,
  type LucideIcon,
  MessageSquare,
  Tag,
  Upload,
  UserMinus,
  UserPlus,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { AuthorBadge } from '@/components/AuthorBadge';
import { BranchBadge } from '@/components/BranchBadge';
import {
  Actor,
  describeEvent,
  type EventView,
  RefLink,
  type TimelineContext,
  TimeLink,
} from '@/components/issue-detail/IssueTimeline';
import { MarkdownBody } from '@/components/MarkdownBody';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { LabelBadge } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { PR_STATE_ICON } from '@/lib/git-icons';
import { cn } from '@/lib/utils';

import type { PRTimelineEntry, PRTimelineLine } from './pr-timeline-model';
import { IssueCommentCard } from './PRComments';
import { ReviewThreadCard } from './ReviewThreadCard';
import type { PRCommentActions, PRThreadActions } from './use-pr-comment-actions';

interface PRTimelineProps {
  pr: GitHubPR;
  entries: PRTimelineEntry[];
  ctx: TimelineContext;
  currentUserLogin?: string;
  commentActions: PRCommentActions;
  threadActions: PRThreadActions;
  /** Rendered after the last entry, on the same line (the new-comment box). */
  footer?: ReactNode;
}

/**
 * The pull request's conversation as GitHub's page shows it: the description,
 * then comments, reviews, review threads and events by time on one vertical
 * line, with each person's consecutive events grouped.
 */
export function PRTimeline({
  pr,
  entries,
  ctx,
  currentUserLogin,
  commentActions,
  threadActions,
  footer,
}: PRTimelineProps) {
  const { t } = useTranslation();
  return (
    <ol className="relative flex flex-col gap-3" data-testid="pr-timeline">
      <span
        aria-hidden
        className="bg-border absolute top-3 bottom-3 left-3 w-px -translate-x-1/2"
      />
      <TimelineRow gutter={<GutterAvatar login={pr.user?.login} url={pr.user?.avatar_url} />}>
        <div
          className="border-border bg-background flex flex-col rounded-md border"
          data-testid="pr-timeline-description"
        >
          <div className="border-border bg-muted/40 text-muted-foreground flex flex-wrap items-center gap-1 border-b px-2 py-1.5 text-xs">
            {pr.user && <Actor actor={pr.user} />}
            <span>{t('review.pullRequests.timeline.opened', 'opened this pull request')}</span>
            <TimeLink at={pr.created_at} url={pr.html_url} now={ctx.now} t={t} />
          </div>
          <div className="p-2">
            {pr.body?.trim() ? (
              <MarkdownBody body={pr.body} repoUrl={ctx.repoUrl} />
            ) : (
              <span className="text-muted-foreground text-xs italic">
                {t('review.pullRequests.timeline.noDescription', 'No description provided.')}
              </span>
            )}
          </div>
        </div>
      </TimelineRow>
      {entries.map((entry) => (
        <TimelineEntry
          key={entry.key}
          entry={entry}
          ctx={ctx}
          currentUserLogin={currentUserLogin}
          commentActions={commentActions}
          threadActions={threadActions}
        />
      ))}
      {footer}
    </ol>
  );
}

/** One row on the line: what sits on the line (an avatar or an event icon), then the content. */
export function TimelineRow({
  gutter,
  children,
  testId,
}: {
  gutter: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <li className="relative flex min-w-0 gap-2" data-testid={testId}>
      <div className="flex w-6 shrink-0 justify-center">{gutter}</div>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

export function GutterAvatar({ login, url }: { login?: string | null; url?: string | null }) {
  const name = login || '?';
  return (
    // The ring hides the timeline's line behind the avatar.
    <span className="ring-background flex rounded-full ring-2">
      <Avatar className="h-6 w-6">
        {url && <AvatarImage src={url} alt={name} />}
        <AvatarFallback name={name} textSize="xs">
          {name.charAt(0).toUpperCase()}
        </AvatarFallback>
      </Avatar>
    </span>
  );
}

function GutterIcon({ icon: Icon, className }: { icon: LucideIcon; className?: string }) {
  return (
    <span
      className={cn(
        'bg-muted text-muted-foreground ring-background mt-0.5 flex h-5 w-5 items-center justify-center rounded-full ring-2',
        className,
      )}
    >
      <Icon className="icon-xs" />
    </span>
  );
}

function TimelineEntry({
  entry,
  ctx,
  currentUserLogin,
  commentActions,
  threadActions,
}: {
  entry: PRTimelineEntry;
  ctx: TimelineContext;
  currentUserLogin?: string;
  commentActions: PRCommentActions;
  threadActions: PRThreadActions;
}) {
  switch (entry.kind) {
    case 'comment':
      return (
        <TimelineRow
          gutter={
            <GutterAvatar login={entry.comment.author} url={entry.comment.author_avatar_url} />
          }
        >
          <IssueCommentCard
            c={entry.comment}
            now={ctx.now}
            currentUserLogin={currentUserLogin}
            actions={commentActions}
          />
        </TimelineRow>
      );
    case 'review':
      return <ReviewEntry review={entry.review} ctx={ctx} />;
    case 'thread':
      return (
        <ThreadEntry
          thread={entry.thread}
          ctx={ctx}
          currentUserLogin={currentUserLogin}
          commentActions={commentActions}
          threadActions={threadActions}
        />
      );
    case 'events':
      return <EventGroup entry={entry} ctx={ctx} />;
  }
}

// ── Reviews and review threads ──

const REVIEW_VIEW: Record<
  PRReview['state'],
  { icon: LucideIcon; iconClass?: string; key: string; fallback: string }
> = {
  APPROVED: {
    icon: Check,
    iconClass: 'bg-status-success text-background',
    key: 'review.pullRequests.timeline.approved',
    fallback: 'approved these changes',
  },
  CHANGES_REQUESTED: {
    icon: FileDiff,
    iconClass: 'bg-status-error text-background',
    key: 'review.pullRequests.timeline.changesRequested',
    fallback: 'requested changes',
  },
  COMMENTED: { icon: Eye, key: 'review.pullRequests.timeline.reviewed', fallback: 'reviewed' },
  DISMISSED: {
    icon: EyeOff,
    key: 'review.pullRequests.timeline.reviewDismissed',
    fallback: 'reviewed (dismissed)',
  },
  PENDING: { icon: Eye, key: 'review.pullRequests.timeline.reviewed', fallback: 'reviewed' },
};

function ReviewEntry({ review, ctx }: { review: PRReview; ctx: TimelineContext }) {
  const { t } = useTranslation();
  const view = REVIEW_VIEW[review.state];
  return (
    <TimelineRow
      gutter={<GutterIcon icon={view.icon} className={view.iconClass} />}
      testId={`pr-timeline-review-${review.id}`}
    >
      <div className="flex flex-col gap-1.5">
        <div className="text-muted-foreground flex flex-wrap items-center gap-1 pt-0.5 text-xs">
          <Actor actor={{ login: review.author, avatar_url: review.author_avatar_url }} />
          <span>{t(view.key, view.fallback)}</span>
          <TimeLink at={review.submitted_at} url={review.html_url} now={ctx.now} t={t} />
        </div>
        {review.body.trim() && (
          <div className="border-border bg-background rounded-md border p-2">
            <MarkdownBody body={review.body} repoUrl={ctx.repoUrl} />
          </div>
        )}
      </div>
    </TimelineRow>
  );
}

function ThreadEntry({
  thread,
  ctx,
  currentUserLogin,
  commentActions,
  threadActions,
}: {
  thread: PRReviewThread;
  ctx: TimelineContext;
  currentUserLogin?: string;
  commentActions: PRCommentActions;
  threadActions: PRThreadActions;
}) {
  const { t } = useTranslation();
  const first = thread.comments[0];
  return (
    <TimelineRow gutter={<GutterIcon icon={MessageSquare} />}>
      <div className="flex flex-col gap-1.5">
        <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-1 pt-0.5 text-xs">
          <Actor actor={{ login: first.author, avatar_url: first.author_avatar_url }} />
          <span>{t('review.pullRequests.timeline.commentedOn', 'commented on')}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-foreground min-w-0 truncate font-mono">{thread.path}</span>
            </TooltipTrigger>
            <TooltipContent variant="mono">{thread.path}</TooltipContent>
          </Tooltip>
          <TimeLink at={first.created_at} now={ctx.now} t={t} />
        </div>
        <ReviewThreadCard
          th={thread}
          now={ctx.now}
          currentUserLogin={currentUserLogin}
          commentActions={commentActions}
          threadActions={threadActions}
        />
      </div>
    </TimelineRow>
  );
}

// ── Event groups ──

function EventGroup({
  entry,
  ctx,
}: {
  entry: Extract<PRTimelineEntry, { kind: 'events' }>;
  ctx: TimelineContext;
}) {
  return (
    <>
      {entry.lines.map((line, index) => (
        <EventLine
          key={line.key}
          line={line}
          // The person is named once, on the group's first line.
          who={index === 0 ? <GroupActor entry={entry} /> : null}
          ctx={ctx}
        />
      ))}
    </>
  );
}

/** The group's person: their GitHub user, else a commit's git author name. */
function GroupActor({ entry }: { entry: Extract<PRTimelineEntry, { kind: 'events' }> }) {
  if (entry.actor) return <Actor actor={entry.actor} />;
  if (entry.actorName) return <AuthorBadge name={entry.actorName} size="xs" />;
  return null;
}

function EventLine({
  line,
  who,
  ctx,
}: {
  line: PRTimelineLine;
  who: ReactNode;
  ctx: TimelineContext;
}) {
  const { t } = useTranslation();
  const view = describeLine(line, ctx, t);
  return (
    <TimelineRow
      gutter={<GutterIcon icon={view.icon} className={view.iconClass} />}
      testId={`pr-timeline-event-${line.kind === 'event' ? line.event.type : line.kind}`}
    >
      <div className="flex min-w-0 flex-col gap-1 pt-0.5 text-xs">
        <div className="text-muted-foreground flex flex-wrap items-center gap-1">
          {who}
          {view.text}
          <TimeLink at={line.at} now={ctx.now} t={t} />
        </div>
        {view.detail && <div className="flex min-w-0 flex-col gap-1">{view.detail}</div>}
      </div>
    </TimelineRow>
  );
}

type Line<K extends PRTimelineLine['kind']> = Extract<PRTimelineLine, { kind: K }>;
/** The event of type `K`, also when its union member carries two types (review requests). */
type PREvent<K extends PRTimelineEvent['type']> = PRTimelineEvent extends infer E
  ? E extends { type: infer T }
    ? K extends T
      ? E
      : never
    : never
  : never;

function LabelChips({
  labels,
  prefix,
}: {
  labels: { name: string; color: string }[];
  prefix: string;
}) {
  return labels.map((l) => (
    <LabelBadge key={`${prefix}-${l.name}`} color={l.color}>
      {l.name}
    </LabelBadge>
  ));
}

function describeLabels(line: Line<'labels'>, t: TFunction): EventView {
  const added = line.added.length > 0;
  const removed = line.removed.length > 0;
  return {
    icon: Tag,
    text: (
      <>
        {added && <span>{t('issues.timeline.added', 'added')}</span>}
        <LabelChips labels={line.added} prefix="a" />
        {added && removed && <span>{t('review.pullRequests.timeline.and', 'and')}</span>}
        {removed && <span>{t('issues.timeline.removed', 'removed')}</span>}
        <LabelChips labels={line.removed} prefix="r" />
      </>
    ),
  };
}

function describeMentions(line: Line<'mentions'>, ctx: TimelineContext, t: TFunction): EventView {
  return {
    icon: line.events[0].source.kind === 'pr' ? PR_STATE_ICON.OPEN : MessageSquare,
    text: <span>{t('issues.timeline.mentioned', 'mentioned this')}</span>,
    detail: line.events.map((e) => (
      <RefLink key={e.id || e.source.url} item={e.source} ctx={ctx} withTitle />
    )),
  };
}

function CommitRow({ event }: { event: PREvent<'committed'> }) {
  const short = event.commit.sha.slice(0, 7);
  return (
    <a
      href={event.commit.url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-w-0 items-center gap-1.5 hover:underline"
      data-testid={`pr-timeline-commit-${short}`}
    >
      <span className="text-foreground truncate">{event.commit.message}</span>
      <span className="text-muted-foreground shrink-0 font-mono">{short}</span>
    </a>
  );
}

function describeCommits(events: PREvent<'committed'>[], t: TFunction): EventView {
  const count = events.length;
  return {
    icon: GitCommitHorizontal,
    text: (
      <span>
        {t('review.pullRequests.timeline.addedCommits', {
          count,
          defaultValue: count === 1 ? 'added a commit' : `added ${count} commits`,
        })}
      </span>
    ),
    detail: events.map((e) => <CommitRow key={e.id} event={e} />),
  };
}

function describeLine(line: PRTimelineLine, ctx: TimelineContext, t: TFunction): EventView {
  switch (line.kind) {
    case 'labels':
      return describeLabels(line, t);
    case 'mentions':
      return describeMentions(line, ctx, t);
    case 'commits':
      return describeCommits(line.events, t);
    case 'event':
      return describePREvent(line.event, ctx, t);
  }
}

function CommitLink({ commit }: { commit: { sha: string; url: string } | null }) {
  if (!commit) return null;
  return (
    <a
      href={commit.url}
      target="_blank"
      rel="noopener noreferrer"
      className="text-foreground font-mono hover:underline"
    >
      {commit.sha.slice(0, 7)}
    </a>
  );
}

function ReviewerName({ reviewer }: { reviewer: PRTimelineReviewer | null }) {
  if (!reviewer) return null;
  if (reviewer.team) return <span className="text-foreground font-medium">{reviewer.login}</span>;
  return <Actor actor={{ login: reviewer.login, avatar_url: reviewer.avatar_url }} />;
}

type Describer<E extends PRTimelineEvent> = (event: E, t: TFunction) => EventView;

/**
 * How a pull request shows an event: the kinds only a pull request has, and
 * closed / reopened in the pull request's colors. Any other event is shown as
 * the issue timeline shows it.
 */
type PROnlyType = Exclude<PRTimelineEvent['type'], IssueTimelineEvent['type']>;
type PRViewTable = { [K in PROnlyType | 'closed' | 'reopened']: Describer<PREvent<K>> };

const PR_EVENT_VIEWS: PRViewTable = {
  committed: (event, t) => describeCommits([event], t),
  merged: (event, t) => ({
    icon: PR_STATE_ICON.MERGED,
    iconClass: 'bg-git-icon-merged text-background',
    text: (
      <>
        <span>{t('review.pullRequests.timeline.merged', 'merged commit')}</span>
        <CommitLink commit={event.commit} />
        {event.baseRef && <span>{t('review.pullRequests.timeline.into', 'into')}</span>}
        {event.baseRef && <BranchBadge branch={event.baseRef} size="xs" />}
      </>
    ),
  }),
  closed: (_event, t) => ({
    icon: PR_STATE_ICON.CLOSED,
    iconClass: 'bg-status-error text-background',
    text: <span>{t('review.pullRequests.timeline.closed', 'closed this')}</span>,
  }),
  reopened: (_event, t) => ({
    icon: PR_STATE_ICON.OPEN,
    iconClass: 'bg-status-success text-background',
    text: <span>{t('issues.timeline.reopened', 'reopened this')}</span>,
  }),
  'head-force-pushed': (event, t) => ({
    icon: Upload,
    text: (
      <>
        <span>{t('review.pullRequests.timeline.forcePushed', 'force-pushed the branch')}</span>
        {event.before && <span>{t('review.pullRequests.timeline.from', 'from')}</span>}
        <CommitLink commit={event.before} />
        {event.after && <span>{t('review.pullRequests.timeline.to', 'to')}</span>}
        <CommitLink commit={event.after} />
      </>
    ),
  }),
  'review-requested': (event, t) => ({
    icon: UserPlus,
    text: (
      <>
        <span>{t('review.pullRequests.timeline.reviewRequested', 'requested a review from')}</span>
        <ReviewerName reviewer={event.reviewer} />
      </>
    ),
  }),
  'review-request-removed': (event, t) => ({
    icon: UserMinus,
    text: (
      <>
        <span>
          {t('review.pullRequests.timeline.reviewRequestRemoved', 'removed the review request for')}
        </span>
        <ReviewerName reviewer={event.reviewer} />
      </>
    ),
  }),
  'ready-for-review': (_event, t) => ({
    icon: Eye,
    text: (
      <span>
        {t(
          'review.pullRequests.timeline.readyForReview',
          'marked this pull request as ready for review',
        )}
      </span>
    ),
  }),
  'converted-to-draft': (_event, t) => ({
    icon: GitPullRequestDraft,
    text: (
      <span>
        {t('review.pullRequests.timeline.convertedToDraft', 'marked this pull request as draft')}
      </span>
    ),
  }),
  'head-ref-deleted': (event, t) => {
    // Spanish and Portuguese put the noun before the branch ("borró la rama x").
    const after = t('review.pullRequests.timeline.branch', 'branch');
    return {
      icon: GitBranch,
      text: (
        <>
          <span>{t('review.pullRequests.timeline.deleted', 'deleted the')}</span>
          <BranchBadge branch={event.ref} size="xs" />
          {after && <span>{after}</span>}
        </>
      ),
    };
  },
};

function describePREvent(event: PRTimelineEvent, ctx: TimelineContext, t: TFunction): EventView {
  if (event.type in PR_EVENT_VIEWS) {
    // SAFETY: the table's entry for `event.type` takes that type's event; TypeScript
    // cannot correlate the key of a mapped type with the union member it indexes.
    const describe = PR_EVENT_VIEWS[event.type as keyof PRViewTable] as Describer<PRTimelineEvent>;
    return describe(event, t);
  }
  // SAFETY: `PRViewTable` requires an entry for every type only a pull request
  // has, so an event without one is an issue event.
  return describeEvent(event as IssueTimelineEvent, ctx, t);
}
