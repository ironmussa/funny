/**
 * AutomationFailedCard — why the automation run of this thread failed, when the
 * agent itself ended well: its answer could not be read, or its issues could
 * not be opened. Posted by the server as an `automation:failed` event.
 */

import type { ThreadEvent } from '@funny/shared';
import { parseAutomationFailedEventData } from '@funny/shared/contracts/automation-failed';
import { type LucideIcon, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useMinuteTick } from '@/hooks/use-minute-tick';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

import { EventCard, EventCardBar, EventCardBody } from './EventCard';

/** How an automation run ended: in its thread, or in the page of a run that has none. */
export function AutomationOutcomeCard({
  icon: Icon,
  tone,
  title,
  at,
  message,
  testId,
}: {
  icon: LucideIcon;
  tone: 'default' | 'error';
  title: string;
  /** When it ended, or started. */
  at: string;
  message?: string;
  testId: string;
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  return (
    <EventCard tone={tone} padding="none" data-testid={testId}>
      <EventCardBar>
        <span className={cn('shrink-0', tone === 'error' && 'text-destructive')}>
          <Icon className="icon-sm" />
        </span>
        <span className="text-foreground font-medium">{title}</span>
        <span className="thread-timestamp text-muted-foreground ml-auto">
          {timeAgo(at, t, now)}
        </span>
      </EventCardBar>
      {message && (
        <EventCardBody className="text-foreground wrap-anywhere whitespace-pre-wrap">
          {message}
        </EventCardBody>
      )}
    </EventCard>
  );
}

export function AutomationFailedCard({ event }: { event: ThreadEvent }) {
  const { t } = useTranslation();
  const data = parseAutomationFailedEventData(event.data);
  if (!data) return null;

  return (
    <AutomationOutcomeCard
      icon={X}
      tone="error"
      title={t('thread.automationFailed', 'The automation run failed')}
      at={event.createdAt}
      message={data.message}
      testId={`automation-failed-card-${event.id}`}
    />
  );
}
