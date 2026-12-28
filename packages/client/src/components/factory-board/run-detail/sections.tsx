import {
  lintCleanupSource,
  type FactoryMergeApproval,
  reviewAllowsMerge,
} from '@funny/shared/contracts/factory';
/**
 * The sections of a run's detail panel (openspec factory-run-detail, D3), in
 * pipeline order. Each one shows only what the run has reached.
 */
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { CommitChip } from '@/components/CommitChip';
import { RefText } from '@/components/RefText';
import { EventCard, EventCardBar } from '@/components/thread/EventCard';
import { FactoryAnswerCard } from '@/components/thread/FactoryAnswerCard';
import { FactoryRiskReasons } from '@/components/thread/FactoryRiskReasons';
import { ReviewVerdictCard } from '@/components/thread/ReviewAnswerCard';
import { Button } from '@/components/ui/button';
import { LabelBadge } from '@/components/ui/label-badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useLeftViewPath } from '@/hooks/use-left-view';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { storedTriageResult } from '@/lib/factory-answers';
import { isFactoryRunAwaitingMergeApproval } from '@/lib/factory-run-labels';
import { commitUrlOfPullRequest } from '@/lib/pull-request-url';
import { useThreadById } from '@/lib/thread-selectors';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';

import { ApprovalGapNote } from '../ApprovalGapNote';
import { RunChangeKind } from './RunChangeKind';
import { type FactoryRunThreadRole, factoryRunThreadLinks } from './thread-links';
import { useRunMarkdown } from './use-run-markdown';

const short = (sha: string) => sha.slice(0, 7);

export function DetailSection({
  id,
  title,
  aside,
  children,
}: {
  id: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1.5" data-testid={`factory-run-detail-${id}`}>
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        {aside && <div className="ml-auto flex items-center gap-1">{aside}</div>}
      </div>
      <div className="text-muted-foreground flex flex-col gap-1 text-xs">{children}</div>
    </section>
  );
}

/** A button that opens one of the run's threads. */
export function ThreadLink({
  projectId,
  threadId,
  label,
  testId,
}: {
  projectId: string;
  threadId: string | undefined;
  label: string;
  testId: string;
}) {
  const navigate = useStableNavigate();
  const besideQueue = useLeftViewPath();
  if (!threadId) return null;
  return (
    <Button
      size="xs"
      variant="link"
      onClick={() =>
        navigate(
          besideQueue(buildPath(getThreadRoute({ id: threadId, projectId, isScratch: false }))),
        )
      }
      data-testid={testId}
    >
      {label}
      <ExternalLink className="icon-xs" />
    </Button>
  );
}

/** Triage's answer, as its thread shows it, and the kind of change it named. */
export function RunTriage({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const renderBody = useRunMarkdown(run);
  const triage = run.triage;
  if (!triage) return null;
  const result = storedTriageResult(triage);
  const aside = (
    <>
      {triage.superseded && (
        <LabelBadge tone="neutral">{t('factoryRunDetail.superseded', 'Superseded')}</LabelBadge>
      )}
      <ThreadLink
        projectId={run.projectId}
        threadId={triage.threadId}
        label={t('factoryRunDetail.thread', 'Thread')}
        testId="factory-run-detail-triage-thread"
      />
    </>
  );
  return (
    <section
      className="text-muted-foreground flex flex-col gap-3 text-xs"
      data-testid="factory-run-detail-triage"
    >
      {result ? (
        <FactoryAnswerCard
          answer={{ role: 'triage', result }}
          aside={aside}
          className="text-foreground"
          renderBody={renderBody}
        />
      ) : (
        // `none`: triage gave no usable answer and the run went on without a contract.
        <EventCard padding="none">
          <EventCardBar>
            <span className="text-foreground min-w-0 break-words">
              {t(
                'factoryRunDetail.triage.none',
                'Triage gave no contract: the review judges against the issue.',
              )}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">{aside}</div>
          </EventCardBar>
        </EventCard>
      )}
      {(triage.decision === 'ready' || triage.decision === 'none') && <RunChangeKind run={run} />}
    </section>
  );
}

/** Every review of the run, oldest first, each as its reviewer's thread shows it. */
export function RunReviews({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const renderBody = useRunMarkdown(run);
  if (run.reviews.length === 0) return null;
  return (
    <ol className="flex flex-col gap-2 text-xs" data-testid="factory-run-detail-reviews">
      {run.reviews.map((review, index) => (
        <li
          key={`${review.sha}-${review.reviewedAt}`}
          data-testid={`factory-run-detail-review-${index}`}
        >
          <ReviewVerdictCard
            review={review}
            commitUrl={commitUrlOfPullRequest(run.prUrl, review.sha)}
            passed={reviewAllowsMerge(review)}
            aside={
              <>
                {review.carriedFrom && (
                  <span className="text-muted-foreground">
                    <RefText
                      text={t('factoryRunDetail.carriedFrom', 'from {{sha}}', {
                        sha: short(review.carriedFrom),
                      })}
                      refs={[
                        {
                          text: short(review.carriedFrom),
                          chip: (
                            <CommitChip
                              sha={review.carriedFrom}
                              url={commitUrlOfPullRequest(run.prUrl, review.carriedFrom)}
                            />
                          ),
                        },
                      ]}
                    />
                  </span>
                )}
                <ThreadLink
                  projectId={run.projectId}
                  threadId={review.threadId}
                  label={t('factoryRunDetail.thread', 'Thread')}
                  testId={`factory-run-detail-review-thread-${index}`}
                />
              </>
            }
            renderBody={renderBody}
          />
        </li>
      ))}
    </ol>
  );
}

/**
 * A member's approval to merge the high-risk change: the commit they approved
 * and each commit the factory moved it to (openspec
 * factory-approval-survives-integration), so what merged on a moved approval
 * can be read afterwards.
 */
function RunMergeApproval({
  approval,
  prUrl,
}: {
  approval: FactoryMergeApproval;
  prUrl: string | null;
}) {
  const { t } = useTranslation();
  const moves = approval.moves ?? [];
  const approvedSha = approval.carriedFrom ?? approval.sha;
  return (
    <div className="flex flex-col gap-0.5" data-testid="factory-run-detail-approval">
      <p>
        {t('factoryRunDetail.approvedAt', 'Merge approved at')}{' '}
        <CommitChip
          sha={approvedSha}
          url={commitUrlOfPullRequest(prUrl, approvedSha)}
          className="align-middle"
        />
      </p>
      {moves.length > 0 && (
        <ul className="flex flex-col gap-0.5 border-l pl-2">
          {moves.map((move, index) => (
            <li key={move.to} data-testid={`factory-run-detail-approval-move-${index}`}>
              {t('factoryRunDetail.approvalMovedTo', 'moved to')}{' '}
              <CommitChip
                sha={move.to}
                url={commitUrlOfPullRequest(prUrl, move.to)}
                className="align-middle"
              />
              {' · '}
              {move.kind === 'same'
                ? t('factoryRunDetail.approvalSameChange', 'same change')
                : t(
                    'factoryRunDetail.approvalAdjustment',
                    '{{lines}} lines differ in {{files}} files',
                    { lines: move.lines, files: move.files.length },
                  )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function RunRiskCi({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const { ciRounds, ciRed, conflicts, agentFixes } = run.metrics;
  if (!run.risk && !run.mergeApproval && ciRounds === 0) return null;
  return (
    <DetailSection id="risk-ci" title={t('factoryRunDetail.riskCi', 'Risk and CI')}>
      {isFactoryRunAwaitingMergeApproval(run) && (
        <ApprovalGapNote
          approval={run.mergeApproval}
          heldSha={run.risk?.headSha}
          prUrl={run.prUrl}
          testId="factory-run-detail-approval-gap"
        />
      )}
      {run.risk && (
        <div className="space-y-1" data-testid="factory-run-detail-risk">
          <p>
            {run.risk.level === 'high'
              ? t('factory.risk.high', 'High risk')
              : t('factoryRunDetail.riskLow', 'Low risk')}
          </p>
          {run.risk.level === 'high' && (
            <FactoryRiskReasons
              reasons={run.risk.reasons}
              prUrl={run.prUrl}
              testId="factory-run-detail-risk-reasons"
            />
          )}
        </div>
      )}
      {lintCleanupSource(run) !== null && (
        <div className="flex flex-col gap-0.5" data-testid="factory-run-detail-lint-cleanup">
          <p>
            {t(
              'factoryRunDetail.lintCleanupTriage',
              'Triage classed it as a lint cleanup of rules that cannot change behavior: its size and its contract risks do not hold it. You can say it is not one.',
            )}
          </p>
          {(run.risk?.waived ?? []).length > 0 && (
            <ul className="text-muted-foreground flex flex-col gap-0.5 border-l pl-2">
              {(run.risk?.waived ?? []).map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {run.mergeApproval && <RunMergeApproval approval={run.mergeApproval} prUrl={run.prUrl} />}
      {ciRounds > 0 && (
        <p data-testid="factory-run-detail-ci">
          {t(
            'factoryRunDetail.ci',
            '{{rounds}} CI rounds · {{red}} red · {{conflicts}} conflicts · {{fixes}} agent fixes',
            {
              rounds: ciRounds,
              red: ciRed,
              conflicts,
              fixes: agentFixes,
            },
          )}
        </p>
      )}
    </DetailSection>
  );
}

function ThreadEntry({
  projectId,
  threadId,
  role,
  steps,
}: {
  projectId: string;
  threadId: string;
  role: FactoryRunThreadRole;
  steps: string[];
}) {
  const { t } = useTranslation();
  const thread = useThreadById(threadId);
  const roles: Record<FactoryRunThreadRole, string> = {
    triage: t('factoryRunDetail.role.triage', 'Triage'),
    implementer: t('factoryRunDetail.role.implementer', 'Implementer'),
    reviewer: t('factoryRunDetail.role.reviewer', 'Reviewer'),
    spec: t('factoryRunDetail.role.spec', 'Spec writer'),
    agent: t('factoryRunDetail.role.agent', 'Agent'),
  };
  return (
    <li className="flex min-w-0 items-center gap-1.5">
      <span className="text-foreground shrink-0">{roles[role]}</span>
      <span className="truncate font-mono">{steps.join(', ')}</span>
      {/* Every row reads the same; the thread's title is on hover, not in the row. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="ml-auto shrink-0">
            <ThreadLink
              projectId={projectId}
              threadId={threadId}
              label={t('factoryRunDetail.thread', 'Thread')}
              testId={`factory-run-detail-thread-${threadId}`}
            />
          </span>
        </TooltipTrigger>
        {thread?.title && (
          <TooltipContent side="left">{threadDisplayTitle(thread.title)}</TooltipContent>
        )}
      </Tooltip>
    </li>
  );
}

export function RunThreads({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const links = factoryRunThreadLinks(run);
  if (links.length === 0) return null;
  return (
    <DetailSection id="threads" title={t('factoryRunDetail.threads', 'Agent threads')}>
      <ul className="flex flex-col gap-0.5">
        {links.map((link) => (
          <ThreadEntry key={link.threadId} projectId={run.projectId} {...link} />
        ))}
      </ul>
      {run.costUsd != null && (
        <p className="text-muted-foreground" data-testid="factory-run-detail-cost">
          {t('factoryRunDetail.cost', 'Cost of its threads: {{cost}}', {
            cost: `$${run.costUsd.toFixed(2)}`,
          })}
        </p>
      )}
    </DetailSection>
  );
}
