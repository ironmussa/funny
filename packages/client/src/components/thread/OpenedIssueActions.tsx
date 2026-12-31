import { Factory, RotateCw, SquarePen } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sendBlockedReason } from '@/components/issues/issue-factory-send';
import {
  canSendIssue,
  IssueFactoryStatus,
  IssuesFactorySendDialog,
  useIssueFactory,
  type IssueFactory,
} from '@/components/issues/IssueFactoryControls';
import { sendOffReason, SendToFactoryButton } from '@/components/issues/SendToFactoryButton';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { retryFactoryRuns } from '@/data/factory/actions';
import { useGitHubItem, useOpenGitHubItems } from '@/data/pull-requests/hooks';
import { useContinueInNewThread } from '@/hooks/use-continue-in-new-thread';
import type { ContinuedIssue } from '@/lib/continue-thread-prompt';
import { ENDED_FACTORY_STATES } from '@/lib/factory-run-labels';
import { useThreadById } from '@/lib/thread-selectors';

const NO_LABELS = () => [];

/** The runs could not be read: neither the issue's state nor that it can be sent is known. */
function FactoryStateUnread({
  projectId,
  issueNumber,
}: {
  projectId: string;
  issueNumber: number;
}) {
  const { t } = useTranslation();
  const [retrying, setRetrying] = useState(false);
  const retry = () => {
    setRetrying(true);
    void retryFactoryRuns(projectId).finally(() => setRetrying(false));
  };
  return (
    <span
      className="text-muted-foreground flex items-center gap-1"
      data-testid={`issue-answer-factory-unread-${issueNumber}`}
    >
      {t('factory.stateUnread')}
      <Button
        variant="ghost"
        size="xs"
        onClick={retry}
        disabled={retrying}
        data-testid={`issue-answer-factory-retry-${issueNumber}`}
      >
        <Spinner icon={RotateCw} size="xs" spinning={retrying} />
        {t('common.retry', 'Retry')}
      </Button>
    </span>
  );
}

/**
 * Where the issue is in the factory, or the button that sends it there. With a
 * factory set up, the button waits until its runs are read: an issue it works
 * on would look unsent.
 */
function IssueFactoryAction({
  projectId,
  factory,
  issueNumber,
  sendable,
  onSend,
}: {
  projectId: string;
  factory: IssueFactory;
  issueNumber: number;
  sendable: number[];
  onSend: () => void;
}) {
  const { t } = useTranslation();
  const run = factory.latestRun.get(issueNumber);
  if (run && !ENDED_FACTORY_STATES.has(run.state)) {
    return (
      <IssueFactoryStatus
        projectId={projectId}
        run={run}
        position={factory.queuePosition.get(issueNumber)}
      />
    );
  }
  if (factory.settings && factory.runsRead === 'loading') return null;
  if (factory.settings && factory.runsRead === 'failed') {
    return <FactoryStateUnread projectId={projectId} issueNumber={issueNumber} />;
  }
  // No dialog opens to say that the factory is paused: the button does.
  const blocked = factory.settings && sendBlockedReason(t, factory.settings);
  return (
    <SendToFactoryButton
      sendOff={blocked ?? sendOffReason(t, factory, sendable)}
      sendableCount={sendable.length}
      selectedCount={1}
      onSend={onSend}
      variant="outline"
      testId={`issue-answer-send-factory-${issueNumber}`}
    />
  );
}

/**
 * What the user can do about an issue an automation opened: work on it in a
 * new thread, or send it to the factory. An issue already closed offers
 * nothing; one the factory works on shows its state there instead.
 */
export function OpenedIssueActions({
  threadId,
  projectId,
  issue,
}: {
  threadId: string;
  projectId: string;
  issue: ContinuedIssue;
}) {
  const { t } = useTranslation();
  const continueInNewThread = useContinueInNewThread(useThreadById(threadId));
  const factory = useIssueFactory(projectId);
  // The same request as the issue's chip; until it answers, the issue counts as open.
  const state = useGitHubItem(projectId, issue.number, true)?.state ?? 'open';
  const [sending, setSending] = useState(false);
  if (state !== 'open' || !factory.canSteer) return null;

  const sendable = canSendIssue(factory, { number: issue.number, state }) ? [issue.number] : [];
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pb-2 pl-8">
      {continueInNewThread && (
        <Button
          size="xs"
          variant="outline"
          onClick={() => continueInNewThread(issue)}
          data-testid={`issue-answer-continue-${issue.number}`}
        >
          <SquarePen className="icon-xs" />
          {t('readOnlyThread.continue')}
        </Button>
      )}
      <IssueFactoryAction
        projectId={projectId}
        factory={factory}
        issueNumber={issue.number}
        sendable={sendable}
        onSend={() => setSending(true)}
      />
      {sending && (
        <SendDialog
          projectId={projectId}
          factory={factory}
          issues={sendable}
          onOpenChange={setSending}
        />
      )}
    </div>
  );
}

/** The Issues tab's send dialog, for issues of the card. */
function SendDialog({
  projectId,
  factory,
  issues,
  onOpenChange,
}: {
  projectId: string;
  factory: IssueFactory;
  issues: number[];
  onOpenChange: (open: boolean) => void;
}) {
  if (!factory.settings || issues.length === 0) return null;
  return (
    <IssuesFactorySendDialog
      open
      onOpenChange={onOpenChange}
      projectId={projectId}
      settings={factory.settings}
      selected={issues}
      // The run does not say the issue's labels: no warning about another lane's.
      labelsOf={NO_LABELS}
      onSent={() => onOpenChange(false)}
    />
  );
}

/**
 * Sends every issue of the card the factory can take, at once: open, and not in
 * it already. Shown for two or more; otherwise the issue's own button does, or
 * says why it cannot.
 */
export function SendAllIssues({
  projectId,
  issueNumbers,
}: {
  projectId: string;
  issueNumbers: number[];
}) {
  const { t } = useTranslation();
  const factory = useIssueFactory(projectId);
  const open = useOpenGitHubItems(projectId, issueNumbers);
  const [sending, setSending] = useState(false);
  const sendable = open.filter((number) => canSendIssue(factory, { number, state: 'open' }));
  const ready =
    factory.settings !== null &&
    factory.runsRead === 'done' &&
    sendBlockedReason(t, factory.settings) === null;
  if (!ready || sendable.length < 2) return null;
  return (
    <>
      <Button
        size="xs"
        variant="outline"
        onClick={() => setSending(true)}
        data-testid="issue-answer-send-all"
      >
        <Factory className="icon-xs" />
        {t('factory.sendAll', { total: sendable.length })}
      </Button>
      {sending && (
        <SendDialog
          projectId={projectId}
          factory={factory}
          issues={sendable}
          onOpenChange={setSending}
        />
      )}
    </>
  );
}
