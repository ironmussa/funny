import type { ComponentProps, ComponentPropsWithoutRef } from 'react';

import { TruncatedText } from '@/components/ui/truncated-text';
import { cn } from '@/lib/utils';

import { HighlightedLine } from './HighlightedLine';

/**
 * The padding of what an open tool card shows under its header: the same in
 * every card, and the same as `EventCardBody`.
 */
export const TOOL_CARD_BODY = 'px-3 py-2';

/** A tool card's header row, and the group its parts below react to. */
export const TOOL_CARD_HEADER = 'group/tool-header hover:bg-accent/30';

/**
 * The header row of a card that can have nothing to open: it is then not a
 * control, so it has no `ToolCardChevron` and does not light up when pointed at.
 */
export function toolCardHeader(canExpand: boolean): string {
  return canExpand ? TOOL_CARD_HEADER : 'group/tool-header';
}

/**
 * The one gray of a header: the call's name, what it acts on and its time. A
 * step lighter than muted text, so the agent's messages stand out from its
 * calls. Full strength while pointed at. The line that says what the agent is
 * doing (`AgentWorkingIndicator`) has it too.
 */
export const TOOL_CARD_TONE =
  'text-muted-foreground/75 group-hover/tool-header:text-muted-foreground';

/** The end of a header (its time, a spinner): last, also after an arrow that follows the summary. */
export const TOOL_CARD_HEADER_END = 'order-2 ml-auto flex shrink-0 items-center gap-2';

/** The name of the tool in a card's header. */
export function ToolCardTitle({ className, ...props }: ComponentPropsWithoutRef<'span'>) {
  return <span className={cn('shrink-0 font-medium', TOOL_CARD_TONE, className)} {...props} />;
}

/**
 * What the call acts on, beside its name: a command (highlighted), a pattern,
 * a description.
 */
export function ToolCardSummary({
  link = false,
  ...props
}: Omit<ComponentProps<typeof TruncatedText>, 'tone' | 'children'> & { link?: boolean }) {
  const isCommand = props.tooltipCode?.language === 'bash';
  return (
    <TruncatedText tone={link ? 'toolHeaderLink' : 'toolHeader'} {...props}>
      {isCommand ? <HighlightedLine code={props.text} language="bash" /> : undefined}
    </TruncatedText>
  );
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
        'shrink-0 tabular-nums',
        TOOL_CARD_TONE,
        !running &&
          'opacity-0 group-hover/tool-header:opacity-100 group-focus-visible/tool-header:opacity-100 group-has-[:focus-visible]/tool-header:opacity-100 [@media(hover:none)]:opacity-100',
        className,
      )}
      {...props}
    />
  );
}
