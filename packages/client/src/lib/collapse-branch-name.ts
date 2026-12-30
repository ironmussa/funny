/**
 * A branch chip with room for only a few letters of its name shows its icon
 * alone; the name is in its tooltip. Whether it fits is measured, since it
 * depends on what else is on the chip's line, and written on the chip as an
 * attribute from the observer itself: no React render, and it lands before the
 * browser paints. The rows of the History graph mount while it scrolls.
 */

/** Fewer visible characters than this (the ellipsis takes one) say nothing about the branch. */
const MIN_VISIBLE_CHARS = 6;

/** How far up to watch for room: the parents of a chip may be as wide as their content. */
const WATCHED_ANCESTORS = 4;

const COLLAPSED = 'data-name-collapsed';

/** On the chip: the collapsed one keeps its icon whole. */
export const COLLAPSIBLE_CHIP_CLASSES = 'group/branch-chip data-name-collapsed:shrink-0';

/** On what a collapsed chip hides. Screen readers still read it. */
export const COLLAPSIBLE_NAME_CLASSES = 'group-data-name-collapsed/branch-chip:sr-only';

/** Whether the name is cut to too few characters. All have one width: the name is monospace. */
function isCramped(name: HTMLElement): boolean {
  const { clientWidth, scrollWidth } = name;
  if (scrollWidth <= clientWidth) return false;
  const length = name.textContent?.length ?? 0;
  return (clientWidth / scrollWidth) * length < MIN_VISIBLE_CHARS;
}

/** What gives a collapsed chip room again when it changes size or goes away. */
function roomAround(chip: HTMLElement): Element[] {
  const around: Element[] = [...(chip.parentElement?.children ?? [])].filter((el) => el !== chip);
  let ancestor = chip.parentElement;
  for (let level = 0; ancestor && level < WATCHED_ANCESTORS; level++) {
    around.push(ancestor);
    ancestor = ancestor.parentElement;
  }
  return around;
}

/**
 * Ref callback of a chip whose name is marked with `data-chip-name`: collapses
 * and expands the chip as its room changes.
 */
export function collapseBranchName(chip: HTMLElement | null): (() => void) | undefined {
  const name = chip?.querySelector<HTMLElement>('[data-chip-name]');
  if (!chip || !name) return undefined;

  let frame = 0;
  const observer = new ResizeObserver(() => {
    const wasCollapsed = chip.hasAttribute(COLLAPSED);
    // A collapsed name has no width: show it to measure, before anything is painted.
    if (wasCollapsed) chip.removeAttribute(COLLAPSED);
    const collapsed = isCramped(name);
    if (collapsed) chip.setAttribute(COLLAPSED, '');
    if (collapsed === wasCollapsed) return;

    // The chip just changed size. Watching it now would report that as an
    // undelivered notification (a window error), so the next frame starts.
    observer.disconnect();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      for (const el of collapsed ? roomAround(chip) : [chip]) observer.observe(el);
    });
  });
  observer.observe(chip);

  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
