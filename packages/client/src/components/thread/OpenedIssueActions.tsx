import { SquarePen } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  canSendIssue,
  IssueFactoryStatus,
  IssuesFactorySendDialog,
  useIssueFactory,
} from '@/components/issues/IssueFactoryControls';
import { sendOffReason, SendToFactoryButton } from '@/components/issues/SendToFactoryButton';
import { Button } from '@/components/ui/button';
import { useGitHubItem } from '@/data/pull-requests/hooks';
import { useContinueInNewThread } from '@/hooks/use-continue-in-new-thread';
import type { ContinuedIssue } from '@/lib/continue-thread-prompt';
import { ENDED_FACTORY_STATES } from '@/lib/factory-run-labels';
import { useThreadById } from '@/lib/thread-selectors';

const NO_LABELS = () => [];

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

  const run = factory.latestRun.get(issue.number);
  const inFactory = run !== undefined && !ENDED_FACTORY_STATES.has(run.state);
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
      {inFactory ? (
        <IssueFactoryStatus
          projectId={projectId}
          run={run}
          position={factory.queuePosition.get(issue.number)}
        />
      ) : (
        <SendToFactoryButton
          sendOff={sendOffReason(t, factory, sendable)}
          sendableCount={sendable.length}
          selectedCount={1}
          onSend={() => setSending(true)}
          variant="outline"
          testId={`issue-answer-send-factory-${issue.number}`}
        />
      )}
      {sending && factory.settings && sendable.length > 0 && (
        <IssuesFactorySendDialog
          open
          onOpenChange={setSending}
          projectId={projectId}
          settings={factory.settings}
          selected={sendable}
          // The run does not say the issue's labels: no warning about another lane's.
          labelsOf={NO_LABELS}
          onSent={() => setSending(false)}
        />
      )}
    </div>
  );
}
