import type { LucideIcon } from 'lucide-react';
import type { HTMLAttributes, ReactNode } from 'react';

import { useTimeAgo } from '@/hooks/use-time-ago';
import { cn } from '@/lib/utils';

/** The background only: `globals.css` gives every structural border the same color. */
const TONE = {
  default: 'bg-muted/30',
  /** It waits for the user's decision. */
  warning: 'bg-status-warning/5',
  /** Something failed. */
  error: 'bg-status-error/5',
} as const;

const PADDING = {
  default: 'px-3 py-2',
  /** A card whose parts pad themselves: `EVENT_CARD_TOGGLE`, or `EventCardBar` over `EventCardBody`. */
  none: 'max-w-full overflow-hidden',
} as const;

/** The full-width header button of a collapsible event card (`padding="none"`). */
export const EVENT_CARD_TOGGLE =
  'hover:bg-accent/30 flex min-h-11 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-md px-3 py-2 text-left';

/**
 * The one frame of the cards the conversation shows between messages: context
 * compacted, files changed, git and workflow events, how a run ended, what the
 * agent waits for or asks. Change their look here, not in a card.
 *
 * How a card is built, so they all read alike:
 * - a title bar (`EventCardBar`): the icon, the title, its details, and at the
 *   end (`EventCardEnd`) the time and what acts on the whole card;
 * - the body under a divider (`EventCardBody`), its answers at the bottom right
 *   (`EventCardActions`): `size="xs"` buttons without an icon, the main one last;
 * - one size of text, the card's (`text-sm`, as the tool cards): the title
 *   (`EventCardTitle`), its details, the rows and the body inherit it. Only buttons,
 *   badges and raw output (a log, an error's text) are `text-xs`;
 * - the state colors the icon (`EventCardIcon`) and the background (`tone`), never
 *   the title;
 * - no margin of its own: the conversation spaces its cards.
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
      className={cn(
        'border-border rounded-lg border text-sm',
        TONE[tone],
        PADDING[padding],
        className,
      )}
      {...props}
    />
  );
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

const ICON_TONE = {
  default: 'text-muted-foreground',
  success: 'text-status-success',
  /** It waits for the user, or they should know. */
  warning: 'text-status-warning',
  error: 'text-status-error',
  /** The turn was cut, as its dot in the sidebar. */
  interrupted: 'text-status-interrupted',
} as const;

/** The icon that opens a title bar, in the color of the card's state. */
export function EventCardIcon({
  icon: Icon,
  tone = 'default',
}: {
  icon: LucideIcon;
  tone?: keyof typeof ICON_TONE;
}) {
  return (
    <Icon
      // oxlint-disable-next-line shadcn/require-static-classes -- ICON_TONE is a static map
      className={cn('icon-sm shrink-0', ICON_TONE[tone])}
      aria-hidden
    />
  );
}

/**
 * The title of a title bar. Its size and weight are the same in every card, so
 * `className` is for its layout only (`truncate`, `flex-1`, `shrink-0`).
 */
export function EventCardTitle({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="event-card-title"
      className={cn('text-foreground text-sm font-medium', className)}
      {...props}
    />
  );
}

/** The end of a title bar: the time, a badge, a button for the whole card. */
export function EventCardEnd({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('text-muted-foreground ml-auto flex shrink-0 items-center gap-2', className)}
      {...props}
    />
  );
}

/** How long ago the event was, at the end of a one-line card; nothing without a date. */
export function EventCardTime({ at }: { at: string | undefined }) {
  const ago = useTimeAgo(at || undefined);
  if (!ago) return null;
  return <span className="thread-timestamp text-muted-foreground ml-auto">{ago}</span>;
}

/** The buttons that answer a card, at its bottom right. */
export function EventCardActions({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex flex-wrap items-center justify-end gap-2', className)} {...props} />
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
        'shrink-0 rounded px-1.5 py-0.5 text-xs font-medium',
        done ? 'bg-status-success/10 text-status-success/80' : 'bg-muted text-muted-foreground',
      )}
    >
      {children}
    </span>
  );
}
