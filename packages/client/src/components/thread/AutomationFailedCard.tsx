/**
 * AutomationFailedCard — why the automation run of this thread failed, when the
 * agent itself ended well: its answer could not be read, or its issues could
 * not be opened. Posted by the server as an `automation:failed` event.
 */

import type { ThreadEvent } from '@funny/shared';
import { parseAutomationFailedEventData } from '@funny/shared/contracts/automation-failed';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useMinuteTick } from '@/hooks/use-minute-tick';
import { timeAgo } from '@/lib/thread-utils';

import { EventCard, EventCardBar, EventCardBody } from './EventCard';

export function AutomationFailedCard({ event }: { event: ThreadEvent }) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const data = parseAutomationFailedEventData(event.data);
  if (!data) return null;

  return (
    <EventCard tone="error" padding="none" data-testid={`automation-failed-card-${event.id}`}>
      <EventCardBar>
        <X className="text-destructive icon-sm shrink-0" />
        <span className="text-foreground font-medium">
          {t('thread.automationFailed', 'The automation run failed')}
        </span>
        <span className="thread-timestamp text-muted-foreground ml-auto">
          {timeAgo(event.createdAt, t, now)}
        </span>
      </EventCardBar>
      <EventCardBody className="text-foreground break-words whitespace-pre-wrap">
        {data.message}
      </EventCardBody>
    </EventCard>
  );
}
