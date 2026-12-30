import { cleanThreadTitle } from '@funny/shared/thread-title';
import type { ReactElement } from 'react';

import { MessageContent } from '@/components/thread/MessageContent';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';

interface QueuedMessageCardProps {
  content: string;
  /** The row's one-line preview, which opens the card. */
  children: ReactElement;
}

/**
 * A queued message as the conversation will show it, over its row while the row
 * is pointed at. The pointer can enter the card, to scroll a long message.
 */
export function QueuedMessageCard({ content, children }: QueuedMessageCardProps) {
  return (
    <HoverCard openDelay={400} closeDelay={100}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      {/* Passing over the rows must not freeze the desktop app's browser each time. */}
      <HoverCardContent
        side="top"
        align="start"
        collisionPadding={8}
        coversBrowser={false}
        data-testid="queue-message-card"
        className="max-h-[min(24rem,var(--available-height))] w-max max-w-[min(36rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain"
      >
        <div className="text-xs break-words [--code-font-size:1em]">
          <MessageContent content={cleanThreadTitle(content).displayTitle || content} />
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
