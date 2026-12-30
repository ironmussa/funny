/**
 * Card for an open declared gate (`approval` step) on the factory board and
 * run detail (openspec factory-definition-and-measurement, task 4.9).
 */
import type { FactoryGateAnswer, FactoryGateDecision } from '@funny/shared/contracts/factory-gates';
import { ClipboardCheck, MessageCircleQuestion } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommitChip } from '@/components/CommitChip';
import {
  EventCard,
  EventCardBar,
  EventCardBody,
  EventCardTitle,
} from '@/components/thread/EventCard';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { commitUrlOfPullRequest } from '@/lib/pull-request-url';

export function FactoryGateCard({
  gate,
  prUrl,
  submitting = false,
  onAnswer,
}: {
  gate: FactoryGateAnswer;
  /** The run's pull request: its repository holds the commit. */
  prUrl: string | null;
  submitting?: boolean;
  onAnswer: (decision: FactoryGateDecision, comment: string) => void;
}) {
  const { t } = useTranslation();
  const [comment, setComment] = useState('');

  const open = gate.state === 'open';
  return (
    <EventCard
      tone={open ? 'warning' : 'default'}
      padding="none"
      data-testid={`factory-gate-card-${gate.id}`}
    >
      <EventCardBar>
        {open ? (
          <MessageCircleQuestion className="icon-sm text-status-warning shrink-0" aria-hidden />
        ) : (
          <ClipboardCheck className="icon-sm text-muted-foreground shrink-0" aria-hidden />
        )}
        <EventCardTitle className="min-w-0 break-words">{gate.stepId}</EventCardTitle>
        {gate.headSha ? (
          <CommitChip
            sha={gate.headSha}
            url={commitUrlOfPullRequest(prUrl, gate.headSha)}
            className="ml-auto"
            data-testid="factory-gate-sha"
          />
        ) : null}
      </EventCardBar>
      <EventCardBody className="text-foreground" data-testid="factory-gate-message">
        {gate.message}
      </EventCardBody>
      {open ? (
        <EventCardBody className="space-y-2">
          <Textarea
            size="xs"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder={t(
              'factory.gate.commentPlaceholder',
              'Optional comment (or reason to reject)',
            )}
            rows={2}
            data-testid="factory-gate-comment"
          />
          <div className="flex items-center justify-end gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={submitting}
              onClick={() => onAnswer('rejected', comment.trim())}
              data-testid="factory-gate-reject"
            >
              {t('factory.gate.reject', 'Reject')}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={submitting}
              onClick={() => onAnswer('approved', comment.trim())}
              data-testid="factory-gate-approve"
            >
              {t('factory.gate.approve', 'Approve')}
            </Button>
          </div>
        </EventCardBody>
      ) : (
        <EventCardBody className="text-muted-foreground" data-testid="factory-gate-settled">
          {gate.state}
          {gate.comment ? `: ${gate.comment}` : ''}
        </EventCardBody>
      )}
    </EventCard>
  );
}
