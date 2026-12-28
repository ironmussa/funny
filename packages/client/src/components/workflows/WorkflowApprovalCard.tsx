import type { WorkflowApproval } from '@funny/shared/contracts/workflow-runs';
import { Workflow } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { ApprovalForm } from '@/components/ApprovalForm';
import { EventCard, EventCardHeader } from '@/components/thread/EventCard';
import { toast } from '@/components/ui/toast';
import { answerWorkflowApproval } from '@/data/workflow-runs/actions';
import { useThreadWorkflowApprovals } from '@/data/workflow-runs/hooks';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { workflowRunPath } from '@/lib/workflow-run-path';

/** What a stored run asks its owner, open until they answer. */
export function WorkflowApprovalCard({
  approval,
  runLink = false,
}: {
  approval: WorkflowApproval;
  /** Offer the run itself: outside its own view. */
  runLink?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const asked = useTimeAgo(approval.createdAt);

  const answer = (decision: 'approve' | 'reject', text?: string) => {
    setBusy(true);
    void answerWorkflowApproval(
      approval,
      decision === 'approve' ? 'approved' : 'rejected',
      text,
    ).match(
      () => setBusy(false),
      // Answered in another tab: the message says how, and the card goes with the next read.
      (error) => {
        setBusy(false);
        toast.warning(error.message);
      },
    );
  };

  return (
    <EventCard
      tone="warning"
      className="space-y-2"
      data-testid={`workflow-approval-${approval.id}`}
    >
      <EventCardHeader className="justify-between">
        <span className="text-foreground flex min-w-0 items-center gap-2 font-medium">
          <Workflow className="icon-sm text-status-warning shrink-0" />
          <span className="truncate">
            {t('workflows.asks', { workflow: approval.workflowName })}
          </span>
        </span>
        <span className="text-muted-foreground flex shrink-0 items-center gap-2">
          {asked}
          {runLink ? (
            <Link
              to={workflowRunPath({ id: approval.runId, projectId: approval.projectId })}
              className="hover:text-foreground underline"
              data-testid={`workflow-approval-run-${approval.id}`}
            >
              {t('workflows.viewRun')}
            </Link>
          ) : null}
        </span>
      </EventCardHeader>
      {approval.deadline === null ? null : (
        <p className="text-muted-foreground">
          {t('workflows.answerBefore', {
            date: new Date(approval.deadline).toLocaleString(i18n.language),
          })}
        </p>
      )}
      <ApprovalForm
        message={approval.message}
        captureResponse={approval.captureResponse}
        busy={busy}
        onAnswer={answer}
      />
    </EventCard>
  );
}

/** What the run of this thread asks, above its composer. */
export function ThreadWorkflowApprovals({ threadId }: { threadId: string }) {
  const approvals = useThreadWorkflowApprovals(threadId);
  if (approvals.length === 0) return null;
  return (
    // The composer's own margins and width, so the cards line up with it.
    <div className="px-3 pb-2 sm:px-4" data-testid="thread-workflow-approvals">
      <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-2">
        {approvals.map((approval) => (
          <WorkflowApprovalCard key={approval.id} approval={approval} runLink />
        ))}
      </div>
    </div>
  );
}
