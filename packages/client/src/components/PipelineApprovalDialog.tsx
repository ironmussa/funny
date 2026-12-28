import { ApprovalForm } from '@/components/ApprovalForm';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { usePendingApprovals } from '@/data/approvals/hooks';
import { respondToApproval, type PendingApproval } from '@/data/approvals/store';

/**
 * Renders a modal whenever there is at least one pending pipeline approval
 * for the current user. Approvals come in via the `pipeline:approval_requested`
 * WS event and are removed by `pipeline:approval_resolved` once a decision
 * is recorded server-side.
 *
 * Multiple pending approvals are queued: this dialog always shows the
 * oldest one first (FIFO by `requestedAt`). The queue depth is shown in
 * the title so the user can see how many gates are waiting.
 */
export function PipelineApprovalDialog() {
  const queue = usePendingApprovals();

  const current: PendingApproval | undefined = queue[0];

  if (!current) return null;

  return <ApprovalDialog key={current.approvalId} approval={current} queueDepth={queue.length} />;
}

interface ApprovalDialogProps {
  approval: PendingApproval;
  queueDepth: number;
}

function ApprovalDialog({ approval, queueDepth }: ApprovalDialogProps) {
  return (
    <Dialog open={true}>
      <DialogContent
        // The pipeline is paused on this gate. Allow closing only by
        // explicit approve/reject so users don't lose the dialog.
        onPointerDownOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
        data-testid={`pipeline-approval-${approval.gateId}`}
      >
        <DialogHeader>
          <DialogTitle>
            Pipeline approval
            {queueDepth > 1 ? (
              <span className="text-muted-foreground ml-2 text-sm font-normal">
                (1 of {queueDepth})
              </span>
            ) : null}
          </DialogTitle>
          <DialogDescription>
            Gate <code className="bg-muted rounded px-1 py-0.5 text-xs">{approval.gateId}</code> is
            waiting for your decision.
          </DialogDescription>
        </DialogHeader>
        {/* Answering hides the approval at once; a refused answer brings it back with the error. */}
        <ApprovalForm
          message={approval.message}
          captureResponse={approval.captureResponse}
          error={approval.submitError}
          onAnswer={(decision, text) => void respondToApproval(approval.approvalId, decision, text)}
        />
      </DialogContent>
    </Dialog>
  );
}
