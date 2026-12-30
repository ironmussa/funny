import { encodeFactoryRunReason } from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';
/**
 * The error of a factory thread's pipeline, as a card in the thread at the
 * time it happened: where the run stopped, why, and the member's controls. The footer
 * indicator shows the same failure, but only when its popover is opened; this
 * card makes it visible without looking for it. It goes away once the run is
 * retried (the failure is cleared) or moves on.
 */
import { MessageSquareText, ShieldAlert, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { FactoryRunControls } from '@/components/thread/FactoryRunControls';
import { useFactoryRunForThread } from '@/data/factory/hooks';
import type { FactoryRun } from '@/lib/api/factory';
import {
  factoryRunFailedStep,
  factoryRunReasonDetail,
  factoryRunReasonText,
  isFactoryRunAwaitingMergeApproval,
  isFactoryRunFailed,
  isFactoryRunNoChange,
  isFactoryRunNotPushed,
  isFactoryRunUnsavedWork,
  factoryRunBanner,
} from '@/lib/factory-run-labels';
import { useThreadById } from '@/lib/thread-selectors';
import { isFactoryThread } from '@/lib/thread-variant';

import { EventCard, EventCardBar, EventCardBody } from './EventCard';
import { FactoryRiskReasons } from './FactoryRiskReasons';
import { FactoryRunText } from './FactoryRunText';

export function FactoryRunFailureCard({
  threadId,
  agentRunning,
}: {
  threadId?: string;
  /** The agent is working on the thread again (a take-over): its own status shows. */
  agentRunning: boolean;
}) {
  const thread = useThreadById(threadId);
  if (agentRunning || !threadId || !thread?.projectId || !isFactoryThread(thread)) return null;
  return <FactoryRunFailure projectId={thread.projectId} threadId={threadId} />;
}

/** The failure (or "no change") card of the run that started `threadId`, while it shows one. */
type NoChangeRun = Parameters<typeof isFactoryRunNotPushed>[0] & { issueNumber: number | null };

/**
 * The no-change card's title: the agent did not push, left its changes
 * uncommitted, or made no change. Unsaved work is a change: saying "no change"
 * over a list of changed files misled the member (#619).
 */
function noChangeTitle(t: TFunction, run: NoChangeRun): string {
  if (isFactoryRunNotPushed(run)) {
    return t('factory.noChange.notPushedTitle', 'The agent did not push its commits');
  }
  if (isFactoryRunUnsavedWork(run)) {
    return t('factory.noChange.unsavedTitle', 'The agent did not commit its changes');
  }
  return t('factory.noChange.title', 'The agent made no change');
}

/**
 * What the card says of a run that left no pull request without an error:
 * committed but never pushed, unsaved work in its checkout, or no change.
 */
function noChangeBody(t: TFunction, run: NoChangeRun): string {
  const issue = { issue: run.issueNumber };
  if (isFactoryRunNotPushed(run)) {
    return t(
      'factory.noChange.notPushedBody',
      'It committed in its checkout but ended its turn before pushing, so there is no pull request. The checkout was kept (its path is on issue #{{issue}}). Follow up on this thread to have it push and open the pull request, or retry the run.',
      issue,
    );
  }
  if (isFactoryRunUnsavedWork(run)) {
    return t(
      'factory.noChange.unsavedBody',
      'It opened no pull request and committed nothing, but left unsaved work in its checkout, which was kept (its path is on issue #{{issue}}). Follow up on this thread to have it commit and open the pull request, or retry the run.',
      issue,
    );
  }
  return t(
    'factory.noChange.body',
    'It opened no pull request and committed nothing. Its explanation is posted on issue #{{issue}}, now marked for triage: close the issue, or retry the run.',
    issue,
  );
}

function failureCardTitle(t: TFunction, heldReason: string | null, step: string | null): string {
  if (heldReason) return heldReason;
  if (step) {
    return t('factory.failure.titleAtStep', 'The factory pipeline stopped at {{step}}', { step });
  }
  return t('factory.failure.title', 'The factory pipeline stopped on an error');
}

function isNoChangeVariant(run: FactoryRun): boolean {
  return isFactoryRunNoChange(run) || isFactoryRunUnsavedWork(run) || isFactoryRunNotPushed(run);
}

function NoChangeFailureCard({
  projectId,
  run,
  controls,
}: {
  projectId: string;
  run: FactoryRun;
  controls: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <EventCard padding="none" data-testid="factory-run-no-change-card">
      <EventCardBar>
        <MessageSquareText className="text-muted-foreground icon-sm shrink-0" />
        <span className="text-foreground font-medium">{noChangeTitle(t, run)}</span>
        <span className="text-muted-foreground ml-auto">
          <FactoryRunText text={factoryRunBanner(t, run)} run={run} projectId={projectId} />
        </span>
      </EventCardBar>
      <EventCardBody className="space-y-2">
        <p className="text-foreground">
          <FactoryRunText text={noChangeBody(t, run)} run={run} projectId={projectId} />
        </p>
        {controls}
      </EventCardBody>
    </EventCard>
  );
}

export function FactoryRunFailure({
  projectId,
  threadId,
}: {
  projectId: string;
  threadId: string;
}) {
  const { t } = useTranslation();
  const run = useFactoryRunForThread(projectId, threadId);
  if (!run || !(isFactoryRunFailed(run) || isFactoryRunNoChange(run))) return null;
  const controls = (
    <div className="flex items-center justify-end gap-1">
      <FactoryRunControls
        projectId={projectId}
        run={run}
        testId={(button) => `factory-run-failure-${button}`}
      />
    </div>
  );

  // Not an error: the agent found nothing to change and said why on the issue
  // (the run ended), committed nothing but left work in its checkout, or
  // committed but never pushed.
  if (isNoChangeVariant(run)) {
    return <NoChangeFailureCard projectId={projectId} run={run} controls={controls} />;
  }

  const step = factoryRunFailedStep(run);
  // A merge gate's hold (high risk, no review, …) reads as what it is, with why.
  const shortReason = run.reason ? factoryRunReasonText(t, run.reason) : null;
  // Only a reason with wording of its own: the server's text is the detail below.
  const heldReason =
    run.reason && shortReason !== encodeFactoryRunReason(run.reason) ? shortReason : null;
  // The run waits for the member's approval: a decision, not an error.
  const held = isFactoryRunAwaitingMergeApproval(run);
  // Its reasons are a list of their own below, not part of the sentence.
  const detail = factoryRunReasonDetail(t, held ? { ...run, risk: null } : run);

  return (
    <EventCard
      tone={held ? 'warning' : 'error'}
      padding="none"
      data-testid="factory-run-failure-card"
    >
      <EventCardBar>
        {held ? (
          <ShieldAlert className="text-status-warning icon-sm shrink-0" />
        ) : (
          <X className="text-status-error icon-sm shrink-0" />
        )}
        <span className="text-foreground font-medium">{failureCardTitle(t, heldReason, step)}</span>
        <span className="text-muted-foreground ml-auto">
          <FactoryRunText text={factoryRunBanner(t, run)} run={run} projectId={projectId} />
        </span>
      </EventCardBar>
      <EventCardBody className="space-y-2">
        {detail && (
          <p
            className="text-foreground break-words whitespace-pre-wrap"
            data-testid="factory-run-failure-detail"
          >
            {detail}
          </p>
        )}
        {held && run.risk && (
          <FactoryRiskReasons
            reasons={run.risk.reasons}
            prUrl={run.prUrl}
            testId="factory-run-failure-reasons"
          />
        )}
        {controls}
      </EventCardBody>
    </EventCard>
  );
}
