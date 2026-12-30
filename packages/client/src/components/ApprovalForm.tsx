import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

/**
 * What a workflow asks its owner, with the fields and buttons that answer it:
 * the runner's own pipelines in a dialog, stored workflow runs in a card.
 */
export function ApprovalForm({
  message,
  captureResponse,
  error,
  busy = false,
  compact = false,
  onAnswer,
}: {
  message: string;
  captureResponse?: boolean;
  /** Why the last answer was refused. */
  error?: string;
  busy?: boolean;
  /** In a card of the conversation: its smaller controls, and a quiet Reject. */
  compact?: boolean;
  onAnswer: (decision: 'approve' | 'reject', text?: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');

  return (
    <div className="space-y-3">
      <p className="text-foreground text-sm whitespace-pre-wrap">{message}</p>
      {captureResponse ? (
        <div className="space-y-1.5">
          <label htmlFor={`${id}-comment`} className="text-foreground block text-sm font-medium">
            {t('workflows.approval.comment')}
          </label>
          <Textarea
            id={`${id}-comment`}
            data-testid="pipeline-approval-comment"
            placeholder={t('workflows.approval.commentPlaceholder')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
            size={compact ? 'xs' : 'default'}
          />
        </div>
      ) : null}
      <div className="space-y-1.5">
        <label htmlFor={`${id}-reason`} className="text-foreground block text-sm font-medium">
          {t('workflows.approval.reason')}
        </label>
        <Textarea
          id={`${id}-reason`}
          data-testid="pipeline-approval-reason"
          placeholder={t('workflows.approval.reasonPlaceholder')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          size={compact ? 'xs' : 'default'}
        />
      </div>
      {error ? (
        <p className="text-status-error text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button
          variant={compact ? 'ghost' : 'destructive'}
          size={compact ? 'xs' : 'sm'}
          onClick={() => onAnswer('reject', reason.trim())}
          disabled={busy || !reason.trim()}
          data-testid="pipeline-approval-reject"
        >
          {t('workflows.approval.reject')}
        </Button>
        <Button
          size={compact ? 'xs' : 'sm'}
          onClick={() => onAnswer('approve', captureResponse ? comment.trim() : undefined)}
          disabled={busy}
          data-testid="pipeline-approval-approve"
        >
          {t('workflows.approval.approve')}
        </Button>
      </div>
    </div>
  );
}
