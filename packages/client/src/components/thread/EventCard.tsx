import type { HTMLAttributes, ReactNode } from 'react';

import { cn } from '@/lib/utils';

const TONE = {
  default: 'border-border bg-muted/30',
  /** It waits for the user's decision. */
  warning: 'border-status-warning/40 bg-status-warning/5',
  error: 'border-destructive/40 bg-destructive/5',
} as const;

const PADDING = {
  default: 'px-3 py-2',
  /** A card with actions or a form. */
  roomy: 'p-3',
  /** A card whose parts pad themselves: `EVENT_CARD_TOGGLE`, or `EventCardBar` over `EventCardBody`. */
  none: 'max-w-full overflow-hidden',
} as const;

/** The default frame, for an element that is a card only in some states. */
export const EVENT_CARD_FRAME = cn('rounded-lg border text-xs', TONE.default, PADDING.default);

/** The full-width header button of a collapsible event card (`padding="none"`). */
export const EVENT_CARD_TOGGLE =
  'hover:bg-accent/30 flex min-h-11 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-md px-3 py-2 text-left';

/**
 * The one frame of the cards the conversation shows between messages: context
 * compacted, files changed, git and workflow events, how a run ended, what the
 * agent waits for or asks. Change their look here, not in a card.
 */
export function EventCard({
  tone = 'default',
  padding = 'default',
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  tone?: keyof typeof TONE;
  padding?: keyof typeof PADDING;
}) {
  return (
    <div
      className={cn('rounded-lg border text-xs', TONE[tone], PADDING[padding], className)}
      {...props}
    />
  );
}

/** A card's title row: the same height with or without a button in it. */
export function EventCardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex min-h-7 items-center gap-2', className)} {...props} />;
}

/** The title bar of a card with a body under a divider (`padding="none"`). */
export function EventCardBar({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex min-h-11 min-w-0 items-center gap-2 px-3 py-2', className)}
      {...props}
    />
  );
}

/** The divider's class, for a body that is not a padded `div` (a list, an editor). */
export const EVENT_CARD_DIVIDER = 'border-border/40 border-t';

/** The padded body under an `EventCardBar`. */
export function EventCardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(EVENT_CARD_DIVIDER, 'px-3 py-2', className)} {...props} />;
}

/** What happened to a card that asked something: answered (`done`), or closed without an answer. */
export function EventCardBadge({ done = true, children }: { done?: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1.5 py-0.5 font-medium',
        done ? 'bg-status-success/10 text-status-success/80' : 'bg-muted text-muted-foreground',
      )}
    >
      {children}
    </span>
  );
}
