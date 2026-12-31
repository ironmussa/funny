import type { ReactNode } from 'react';

import { HoverTimeMenu } from '@/components/ui/hover-time-menu';
import { cn } from '@/lib/utils';

/**
 * The look every one-line row of a list of threads shares: the thread rows
 * (`ThreadItem`) and the automation inbox's runs (`InboxRunRow`). Change it
 * here, so the lists stay alike.
 */

/** The row's box. It carries `group/thread`, which drives the hover actions (`HoverTimeMenu`). */
export function rowClass(selected: boolean): string {
  return cn(
    'group/thread w-full flex items-stretch rounded-md min-w-0',
    selected
      ? 'bg-sidebar-selected text-foreground'
      : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
  );
}

/** The part of the row that opens it: the title, and a second line when there is one. */
export const ROW_MAIN =
  'flex min-w-0 flex-1 flex-col gap-1 overflow-hidden bg-transparent py-1.5 pl-2 text-left';

/** The font and color of the messages' text (`.prose`), whatever the row's tone. */
export const ROW_TITLE =
  'text-foreground font-[family-name:var(--font-reading,var(--font-sans))] text-sm leading-tight';

/** The right end of the row: its time, and the actions that take its place on hover. */
export const ROW_END = 'flex shrink-0 items-start gap-1.5 pt-1.5 pr-1.5 pl-2';

/** The height of the title's line (`text-sm leading-tight`), so the time lines up with the title. */
export const TITLE_LINE_HEIGHT = 'h-[1.09375rem]';

/**
 * The row's time, smaller than the title but on the title's baseline: an outer
 * line box of the title's font and line height (`text-sm leading-tight`), whose
 * strut sets the baseline, holding the smaller text inline.
 */
function TimeOnTitleLine({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span className={cn('block text-sm leading-tight whitespace-nowrap', className)}>
      <span className="text-xs tabular-nums">{children}</span>
    </span>
  );
}

/**
 * The right end of a row's title line at rest: its status when it has one to
 * show, else its time. The slot is as wide as the longest time, so the title
 * keeps its width when the status changes; the glyph is centered where the ⋮
 * button comes in on hover.
 */
export function RowRestSlot({
  glyph,
  text,
  descriptionId,
  time,
  narrow = false,
  testId,
}: {
  /** The status's dot or icon, in place of the time; none for a row at rest. */
  glyph?: ReactNode;
  /** The status in words, with the time it takes the place of: "Failed · 2d". */
  text?: string;
  /** The id of those words, which describe the row's button. */
  descriptionId?: string;
  time: string;
  /** Only as wide as the ⋮ that takes its place, so what is before it stays beside the ⋮. */
  narrow?: boolean;
  testId: string;
}) {
  return (
    // `status-glyph-dots`: statuses show as dots here instead of icons.
    <span
      className={cn(
        'status-glyph-dots flex items-center justify-end',
        narrow ? 'min-w-7' : 'min-w-10',
        TITLE_LINE_HEIGHT,
      )}
      data-testid={testId}
    >
      {glyph ? (
        <>
          <span className="flex w-7 justify-center">{glyph}</span>
          <span id={descriptionId} className="sr-only">
            {text}
          </span>
        </>
      ) : (
        <TimeOnTitleLine className="text-muted-foreground pr-1">{time}</TimeOnTitleLine>
      )}
    </span>
  );
}

/**
 * The row's actions, laid over the end of its title on hover, where the time
 * was. `open` keeps them shown while a menu of theirs is open.
 */
export function RowHoverActions({
  rest,
  selected,
  open,
  children,
}: {
  /** What the end of the row shows at rest: its time or status; null for nothing. */
  rest: ReactNode;
  selected: boolean;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <HoverTimeMenu
      time={rest}
      open={open}
      group="thread"
      layout="overlay"
      // One title line high (`TITLE_LINE_HEIGHT`): the time and the hover icons
      // sit centered on the title, also in a row with a second line.
      className={TITLE_LINE_HEIGHT}
      // They cover the end of the title: an opaque background of the row's color
      // (the hovered row's `bg-accent/50` laid on the sidebar, or the selected row's).
      menuSurface={selected ? 'selected' : 'sidebar'}
    >
      <div className={cn('flex items-center gap-0.5 rounded-md pl-1', !selected && 'bg-accent/50')}>
        {children}
      </div>
    </HoverTimeMenu>
  );
}
