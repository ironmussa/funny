import type { GitHubPR, PRDetail } from '@funny/shared';
import type { TFunction } from 'i18next';
import { Check, CircleDashed, X } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';

import { prCiSummary, type PRCiCheckState, type PRCiSummary } from './pr-ci-summary';

const CHECK_ICON: Record<PRCiCheckState, ReactNode> = {
  failed: <X className="text-status-error size-3 shrink-0" />,
  running: <Spinner size="xs" className="shrink-0" />,
  queued: <CircleDashed className="text-muted-foreground size-3 shrink-0" />,
  passed: <Check className="text-status-success size-3 shrink-0" />,
};

const SUMMARY_ICON: Record<PRCiSummary['state'], ReactNode> = {
  failed: CHECK_ICON.failed,
  running: CHECK_ICON.running,
  passed: CHECK_ICON.passed,
};

function CiChecksTooltip({ summary }: { summary: PRCiSummary }) {
  return (
    <div className="flex max-w-xs flex-col gap-0.5">
      {summary.checks.map((check, index) => (
        <div key={`${check.name}-${index}`} className="flex items-center gap-1.5">
          {CHECK_ICON[check.state]}
          <span className="truncate">{check.name}</span>
        </div>
      ))}
    </div>
  );
}

function CiStatus({ summary }: { summary: PRCiSummary }) {
  const { t } = useTranslation();
  const parts: { key: string; text: string; className?: string }[] = [
    {
      key: 'done',
      text: t('review.pullRequests.ci.done', 'CI {{done}}/{{total}}', {
        done: summary.done,
        total: summary.total,
      }),
    },
  ];
  if (summary.failed > 0)
    parts.push({
      key: 'failed',
      text: t('review.pullRequests.ci.failed', '{{count}} failed', { count: summary.failed }),
      className: 'text-status-error',
    });
  if (summary.running > 0)
    parts.push({
      key: 'running',
      text: t('review.pullRequests.ci.running', '{{count}} running', { count: summary.running }),
      className: 'text-status-pending',
    });
  if (summary.queued > 0)
    parts.push({
      key: 'queued',
      text: t('review.pullRequests.ci.queued', '{{count}} queued', { count: summary.queued }),
    });
  if (summary.state === 'passed')
    parts.push({
      key: 'passed',
      text: t('review.pullRequests.ci.passed', 'passed'),
      className: 'text-status-success',
    });

  return (
    <WithTooltip label={<CiChecksTooltip summary={summary} />}>
      <span className="inline-flex items-center gap-1" data-testid="pr-ci-status">
        {SUMMARY_ICON[summary.state]}
        {parts.map((part, index) => (
          <Fragment key={part.key}>
            {index > 0 ? <span>&middot;</span> : null}
            <span className={part.className}>{part.text}</span>
          </Fragment>
        ))}
      </span>
    </WithTooltip>
  );
}

type StatusNote = { key: string; text: string; className?: string };

/** Draft, review decision and whether it can merge, as text. */
function statusNotes(t: TFunction, detail: PRDetail | undefined, pr: PRListFields): StatusNote[] {
  const draft = detail ? detail.draft : pr.draft;
  const merged = detail ? detail.merged : !!pr.merged_at;
  const found = [
    draft ? DRAFT_NOTE : undefined,
    REVIEW_NOTES.get(detail?.review_decision ?? ''),
    merged ? undefined : MERGE_NOTES.get(detail?.mergeable_state ?? ''),
  ].filter((note): note is StatusNote => note !== undefined);
  return found.map((note) => ({ ...note, text: t(note.key, note.text) }));
}

type PRListFields = Pick<GitHubPR, 'draft' | 'merged_at'>;

const DRAFT_NOTE: StatusNote = { key: 'review.pullRequests.draft', text: 'Draft' };

const REVIEW_NOTES = new Map<string, StatusNote>([
  [
    'APPROVED',
    { key: 'review.pullRequests.approved', text: 'Approved', className: 'text-status-success' },
  ],
  [
    'CHANGES_REQUESTED',
    {
      key: 'review.pullRequests.changesRequested',
      text: 'Changes requested',
      className: 'text-status-error',
    },
  ],
  ['REVIEW_REQUIRED', { key: 'review.pullRequests.reviewRequired', text: 'Review required' }],
  ['REVIEW_REQUESTED', { key: 'review.pullRequests.reviewRequested', text: 'Review requested' }],
]);

const MERGE_NOTES = new Map<string, StatusNote>([
  ['mergeable', { key: 'review.pullRequests.readyToMerge', text: 'Ready to merge' }],
  [
    'conflicting',
    {
      key: 'review.pullRequests.mergeConflicts',
      text: 'Merge conflicts',
      className: 'text-status-error',
    },
  ],
]);

/**
 * A pull request row's status as one line of text (no chips): its CI (checks
 * done out of the total, failed, running, queued; each check on hover), then
 * whether it is a draft, its review decision, and whether it can merge.
 */
export function PRStatusLine({
  pr,
  detail,
  'data-testid': testId,
}: {
  pr: PRListFields;
  /** The PR's detail; until it loads only the list's own fields show. */
  detail: PRDetail | undefined;
  'data-testid'?: string;
}) {
  const { t } = useTranslation();
  const summary = detail ? prCiSummary(detail) : null;
  const notes = statusNotes(t, detail, pr);
  if (!summary && notes.length === 0) return null;
  return (
    <div
      className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs"
      data-testid={testId}
    >
      {summary ? <CiStatus summary={summary} /> : null}
      {notes.map((note, index) => (
        <Fragment key={note.key}>
          {summary || index > 0 ? <span>&middot;</span> : null}
          <span className={note.className}>{note.text}</span>
        </Fragment>
      ))}
    </div>
  );
}
