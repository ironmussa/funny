import type { ComponentPropsWithoutRef } from 'react';

import { cn } from '@/lib/utils';

/** A tool card's header row, and the group its parts below react to. */
export const TOOL_CARD_HEADER = 'group/tool-header hover:bg-accent/30';

/**
 * The gray of a finished call's name: a step lighter than muted text, so the
 * agent's messages stand out from its calls. Full strength while pointed at.
 */
export const TOOL_CARD_TONE =
  'text-muted-foreground/75 group-hover/tool-header:text-muted-foreground';

/** The name of the tool in a card's header. */
export function ToolCardTitle({ className, ...props }: ComponentPropsWithoutRef<'span'>) {
  return <span className={cn('shrink-0 font-medium', TOOL_CARD_TONE, className)} {...props} />;
}

/**
 * The time in a card's header. A running call's counts and always shows; a
 * finished call's shows while its header is pointed at or has keyboard focus,
 * and always on a touch screen, which has no hover. It keeps its place while
 * hidden, so nothing moves.
 */
export function ToolCardTime({
  running = false,
  className,
  ...props
}: ComponentPropsWithoutRef<'span'> & { running?: boolean }) {
  return (
    <span
      className={cn(
        'text-muted-foreground shrink-0 tabular-nums',
        !running &&
          'opacity-0 group-hover/tool-header:opacity-100 group-focus-visible/tool-header:opacity-100 group-has-[:focus-visible]/tool-header:opacity-100 [@media(hover:none)]:opacity-100',
        className,
      )}
      {...props}
    />
  );
}
