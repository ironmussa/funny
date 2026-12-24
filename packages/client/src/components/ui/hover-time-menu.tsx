import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * Tailwind swap classes keyed by the parent's hover group. They must be written
 * as literal strings so Tailwind's JIT scanner picks them up — building them
 * dynamically (e.g. `group-hover/${name}:opacity-0`) would NOT be emitted.
 *
 * Add a new entry here when a row uses a differently-named `group/<name>`.
 */
const SWAP = {
  /** Unnamed `group` on the parent row (the default). */
  default: {
    time: 'group-hover:opacity-0 group-hover:pointer-events-none',
    menu: 'group-hover:opacity-100',
    menuPointer: 'group-hover:pointer-events-auto',
  },
  /** Parent row carries `group/thread` (sidebar ThreadItem): keyboard focus anywhere in the row swaps too. */
  thread: {
    time: 'group-hover/thread:opacity-0 group-hover/thread:pointer-events-none group-has-[:focus-visible]/thread:opacity-0',
    menu: 'group-hover/thread:opacity-100 group-has-[:focus-visible]/thread:opacity-100',
    menuPointer:
      'group-hover/thread:pointer-events-auto group-has-[:focus-visible]/thread:pointer-events-auto',
  },
} as const;

interface HoverTimeMenuProps {
  /** Resting content (typically a relative timestamp) shown when not hovered. */
  time: ReactNode;
  /** Extra classes for the resting time text. */
  timeClassName?: string;
  /** `subtle`: small muted time text (the commit graph). */
  timeTone?: 'default' | 'subtle';
  /** The menu element (kebab trigger + dropdown) revealed on hover. */
  children: ReactNode;
  /**
   * Force the menu visible (and the time hidden) regardless of hover — pass the
   * dropdown's open state so the swap doesn't flip back while the menu is open.
   */
  open?: boolean;
  /**
   * Which Tailwind hover group drives the swap. The parent row MUST carry the
   * matching `group` / `group/<name>` class. Defaults to the unnamed `group`.
   */
  group?: keyof typeof SWAP;
  /** Extra classes for the swap container (e.g. `min-w-10`). */
  className?: string;
  /**
   * `overlay`: the cell is as wide as the time only, and the menu is laid over
   * the row's content to its left, right-aligned with the time (its last button
   * sits where the time was). The row keeps its width for the title, and the
   * menu never pushes it. Give it a `menuSurface` so it covers what it overlays.
   */
  layout?: 'swap' | 'overlay';
  /**
   * The opaque background of the overlaid menu, the row's own: `sidebar` (a
   * row on the sidebar's surface) or `selected` (the selected row).
   */
  menuSurface?: keyof typeof MENU_SURFACE;
}

const MENU_SURFACE = {
  sidebar: 'bg-sidebar',
  selected: 'bg-sidebar-selected',
} as const;

/**
 * Time-↔-menu swap cell shared by the sidebar thread rows and the commit-graph
 * rows. Both the resting timestamp and the (hover-revealed) kebab menu occupy
 * the SAME grid cell (`col-start-1 row-start-1`), so the row reserves space for
 * one of them — not both — keeping dense rows compact. On hover the time fades
 * out and the menu fades in; the same swap happens while the menu holds
 * keyboard focus, and while `open` is true the menu stays pinned.
 */
export function HoverTimeMenu({
  time,
  timeClassName,
  timeTone = 'default',
  children,
  open = false,
  group = 'default',
  className,
  layout = 'swap',
  menuSurface,
}: HoverTimeMenuProps) {
  const swap = SWAP[group];
  const overlay = layout === 'overlay';
  return (
    <div
      className={cn(
        'group/swap',
        overlay
          ? 'relative flex items-center justify-end'
          : 'grid place-items-center justify-items-center',
        className,
      )}
    >
      <span
        className={cn(
          overlay ? 'text-right' : 'col-start-1 row-start-1',
          swap.time,
          // Keyboard users reach the menu by tabbing to it: hide the time while
          // the menu holds focus, like on hover.
          'group-focus-within/swap:pointer-events-none group-focus-within/swap:opacity-0',
          timeTone === 'subtle' && 'text-muted-foreground text-2xs',
          timeClassName,
          open && 'pointer-events-none opacity-0',
        )}
      >
        {time}
      </span>
      <div
        className={cn(
          'flex items-center opacity-0 focus-within:opacity-100',
          overlay
            ? 'pointer-events-none absolute top-1/2 right-0 z-10 -translate-y-1/2 rounded-md focus-within:pointer-events-auto'
            : 'col-start-1 row-start-1',
          swap.menu,
          overlay && swap.menuPointer,
          open && 'opacity-100!',
          open && overlay && 'pointer-events-auto',
          menuSurface && MENU_SURFACE[menuSurface],
        )}
      >
        {children}
      </div>
    </div>
  );
}
