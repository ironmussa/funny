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

import { EventCard, EventCardHeader } from './EventCard';

export function AutomationFailedCard({ event }: { event: ThreadEvent }) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const data = parseAutomationFailedEventData(event.data);
  if (!data) return null;

  return (
    <EventCard className="space-y-1" data-testid={`automation-failed-card-${event.id}`}>
      <EventCardHeader>
        <X className="text-status-error icon-sm shrink-0" />
        <span className="text-foreground font-medium">
          {t('thread.automationFailed', 'The automation run failed')}
        </span>
        <span className="thread-timestamp text-muted-foreground ml-auto">
          {timeAgo(event.createdAt, t, now)}
        </span>
      </EventCardHeader>
      <p className="text-foreground whitespace-pre-wrap">{data.message}</p>
    </EventCard>
  );
}
