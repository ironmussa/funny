/**
 * CompactionEventCard — Inline card for context compaction events.
 * Displayed in the thread chat timeline when the agent's context window is compacted.
 */

import { Minimize2 } from 'lucide-react';

import { useTimeAgo } from '@/hooks/use-time-ago';
import type { CompactionEvent } from '@/stores/thread-store';

import { EventCard, EventCardHeader } from './EventCard';

export function CompactionEventCard({ event }: { event: CompactionEvent }) {
  const ago = useTimeAgo(event.timestamp);
  const tokenK = Math.round(event.preTokens / 1000);

  return (
    <EventCard>
      <EventCardHeader>
        <Minimize2 className="icon-sm text-status-warning shrink-0" />
        <span className="text-foreground shrink-0 font-medium">Context compacted</span>
        <span className="text-muted-foreground">
          {tokenK}K tokens → summarized ({event.trigger})
        </span>
        {event.timestamp && (
          <span className="thread-timestamp text-muted-foreground ml-auto">{ago}</span>
        )}
      </EventCardHeader>
    </EventCard>
  );
}
