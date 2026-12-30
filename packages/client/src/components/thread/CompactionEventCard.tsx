/**
 * CompactionEventCard — Inline card for context compaction events.
 * Displayed in the thread chat timeline when the agent's context window is compacted.
 */

import { Minimize2 } from 'lucide-react';

import { useTimeAgo } from '@/hooks/use-time-ago';
import type { CompactionEvent } from '@/stores/thread-store';

import { EventCard, EventCardBar, EventCardIcon, EventCardTitle } from './EventCard';

export function CompactionEventCard({ event }: { event: CompactionEvent }) {
  const ago = useTimeAgo(event.timestamp);
  const tokenK = Math.round(event.preTokens / 1000);

  return (
    <EventCard padding="none">
      <EventCardBar>
        <EventCardIcon icon={Minimize2} />
        <EventCardTitle className="shrink-0">Context compacted</EventCardTitle>
        <span className="text-muted-foreground">
          {tokenK}K tokens → summarized ({event.trigger})
        </span>
        {event.timestamp && (
          <span className="thread-timestamp text-muted-foreground ml-auto">{ago}</span>
        )}
      </EventCardBar>
    </EventCard>
  );
}
