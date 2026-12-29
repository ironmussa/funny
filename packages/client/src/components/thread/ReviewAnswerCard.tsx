import {
  reviewAllowsMerge,
  type FactoryCriterionAnswer,
  type FactoryReviewResult,
} from '@funny/shared/contracts/factory';
import { CircleCheck, CircleHelp, CircleX, ShieldCheck, ShieldX } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { CommitChip } from '@/components/CommitChip';
import { useStoredFactoryReview } from '@/data/factory/hooks';
import { useProjectGitHubRepoUrl } from '@/data/projects/hooks';
import { findingsBySeverity } from '@/lib/factory-run-labels';
import { useThreadById } from '@/lib/thread-selectors';
import { cn } from '@/lib/utils';
import { useOptionalThreadId } from '@/stores/thread-context';

import { AnswerCardRow } from './AnswerCardRow';
import { EventCard, EventCardBar, EventCardBody } from './EventCard';
import { pathCode, ReviewFindingRow } from './ReviewFindingRow';

/** Renders Markdown (passed in: the Markdown renderer renders this card). */
type RenderBody = (body: string) => ReactNode;

const STATUS = {
  met: { Icon: CircleCheck, tone: 'text-status-success' },
  not_met: { Icon: CircleX, tone: 'text-status-error' },
  unverified: { Icon: CircleHelp, tone: 'text-status-warning' },
} as const;

function AnsweredItem({
  status,
  text,
  note,
  children,
}: {
  status: FactoryCriterionAnswer['status'];
  text: string;
  note?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const style = STATUS[status];
  return (
    <li className="flex gap-2">
      <style.Icon
        className={cn('icon-sm mt-0.5 shrink-0', style.tone)}
        role="img"
        aria-label={t(`reviewAnswer.${status}`)}
      />
      <div className="min-w-0 flex-1 space-y-1 break-words">
        <div className="text-foreground">{text}</div>
        {note && <div className="text-muted-foreground">{note}</div>}
        {children}
      </div>
    </li>
  );
}

function CriterionItem({
  criterion: { id, status, evidence, note, text },
  renderBody,
}: {
  criterion: FactoryCriterionAnswer;
  renderBody: RenderBody;
}) {
  const { t } = useTranslation();
  // C0 is always the issue's own problem; the others have the contract's text.
  const label = id === 'C0' ? t('reviewAnswer.issueCriterion') : (text ?? id);
  return (
    <AnsweredItem status={status} text={label} note={note}>
      {evidence && evidence.kind !== 'code' && (
        <div className="text-muted-foreground">{evidence.name}</div>
      )}
      {evidence &&
        evidence.kind !== 'check' &&
        renderBody(pathCode(evidence.path, evidence.kind === 'code' ? evidence.line : undefined))}
    </AnsweredItem>
  );
}

/**
 * The json block a factory reviewer ends with. Once the server stored the
 * answer, the verdict is the one the merge reads and each criterion has its
 * text (the agent names them by id only).
 */
export function ReviewAnswerCard({
  answer,
  renderBody,
}: {
  answer: FactoryReviewResult;
  renderBody: RenderBody;
}) {
  const thread = useThreadById(useOptionalThreadId());
  const repoUrl = useProjectGitHubRepoUrl(thread?.projectId);
  const stored = useStoredFactoryReview(thread, answer.sha);
  return (
    <ReviewVerdictCard
      review={{ ...answer, criteria: stored?.criteria ?? answer.criteria }}
      commitUrl={repoUrl && `${repoUrl}/commit/${answer.sha}`}
      passed={stored ? reviewAllowsMerge(stored) : answer.verdict === 'pass'}
      className="my-2 first:mt-0 last:mb-0"
      renderBody={renderBody}
    />
  );
}

/**
 * A review as what it says: the verdict on the commit, its findings, and the
 * criteria with what shows each one is met.
 */
export function ReviewVerdictCard({
  review,
  commitUrl,
  passed,
  aside,
  className,
  renderBody,
}: {
  review: FactoryReviewResult;
  /** The commit on GitHub, when its repository is known. */
  commitUrl?: string;
  passed: boolean;
  /** After the commit: the run's detail links the reviewer's thread. */
  aside?: ReactNode;
  className?: string;
  renderBody: RenderBody;
}) {
  const { t } = useTranslation();
  const { criteria = [], checklist = [] } = review;
  const criteriaMet = criteria.filter(({ status }) => status === 'met').length;
  const checklistMet = checklist.filter(({ met }) => met).length;
  const VerdictIcon = passed ? ShieldCheck : ShieldX;
  return (
    <EventCard
      tone={passed ? 'default' : 'error'}
      padding="none"
      className={className}
      data-testid="review-answer-card"
    >
      <EventCardBar>
        <VerdictIcon
          className={cn('icon-sm shrink-0', passed ? 'text-status-success' : 'text-status-error')}
          aria-hidden
        />
        <span className="text-foreground font-medium" data-testid="review-answer-verdict">
          {passed ? t('reviewAnswer.passed') : t('reviewAnswer.failed')}
        </span>
        {review.findings.length > 0 && (
          <span className="text-muted-foreground">
            {t('reviewAnswer.findings', { count: review.findings.length })}
          </span>
        )}
        <CommitChip sha={review.sha} url={commitUrl} className="ml-auto" />
        {aside}
      </EventCardBar>
      {review.summary && <EventCardBody>{renderBody(review.summary)}</EventCardBody>}
      {findingsBySeverity(review.findings).map((finding, index) => (
        <ReviewFindingRow
          key={`${finding.title}-${finding.path}-${finding.line}`}
          finding={finding}
          index={index}
          renderBody={renderBody}
        />
      ))}
      {criteria.length > 0 && (
        <AnswerCardRow
          title={t('reviewAnswer.criteriaMet', { met: criteriaMet, total: criteria.length })}
          testId="review-answer-criteria"
          defaultOpen={criteriaMet < criteria.length}
        >
          <ul className="space-y-3">
            {criteria.map((criterion) => (
              <CriterionItem key={criterion.id} criterion={criterion} renderBody={renderBody} />
            ))}
          </ul>
        </AnswerCardRow>
      )}
      {checklist.length > 0 && (
        <AnswerCardRow
          title={t('reviewAnswer.checklistMet', { met: checklistMet, total: checklist.length })}
          testId="review-answer-checklist"
          defaultOpen={checklistMet < checklist.length}
        >
          <ul className="space-y-3">
            {checklist.map(({ item, met, note }) => (
              <AnsweredItem key={item} status={met ? 'met' : 'not_met'} text={item} note={note} />
            ))}
          </ul>
        </AnswerCardRow>
      )}
    </EventCard>
  );
}
