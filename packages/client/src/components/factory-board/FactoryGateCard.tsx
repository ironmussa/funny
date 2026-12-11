/**
 * Card for an open declared gate (`approval` step) on the factory board and
 * run detail (openspec factory-definition-and-measurement, task 4.9).
 */
import type { FactoryGateAnswer, FactoryGateDecision } from '@funny/shared/contracts/factory-gates';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

export function FactoryGateCard({
  gate,
  submitting = false,
  onAnswer,
}: {
  gate: FactoryGateAnswer;
  submitting?: boolean;
  onAnswer: (decision: FactoryGateDecision, comment: string) => void;
}) {
  const { t } = useTranslation();
  const [comment, setComment] = useState('');

  return (
    <div
      className="bg-card space-y-2 rounded-lg border p-3 text-xs"
      data-testid={`factory-gate-card-${gate.id}`}
    >
      <div className="flex items-center justify-between gap-2">
        <Badge variant="outline">{gate.stepId}</Badge>
        {gate.headSha ? (
          <span className="text-muted-foreground font-mono text-xs" data-testid="factory-gate-sha">
            {gate.headSha.slice(0, 7)}
          </span>
        ) : null}
      </div>
      <p className="text-foreground" data-testid="factory-gate-message">
        {gate.message}
      </p>
      {gate.state === 'open' ? (
        <div className="space-y-2">
          <Textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder={t(
              'factory.gate.commentPlaceholder',
              'Optional comment (or reason to reject)',
            )}
            rows={2}
            data-testid="factory-gate-comment"
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => onAnswer('rejected', comment.trim())}
              data-testid="factory-gate-reject"
            >
              {t('factory.gate.reject', 'Reject')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => onAnswer('approved', comment.trim())}
              data-testid="factory-gate-approve"
            >
              {t('factory.gate.approve', 'Approve')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground" data-testid="factory-gate-settled">
          {gate.state}
          {gate.comment ? `: ${gate.comment}` : ''}
        </p>
      )}
    </div>
  );
}
