import { FolderGit2, GitBranch } from 'lucide-react';

import { badgeVariants } from '@/components/ui/badge';
import { HighlightText } from '@/components/ui/highlight-text';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { branchColor } from '@/lib/graph-colors';
import { cn, ICON_SIZE } from '@/lib/utils';

interface BranchBadgeProps {
  branch: string;
  size?: 'xs' | 'sm' | 'md';
  /**
   * `badge` (default): chip colored with the branch's History graph color (`branchColor`), for a
   * branch inside a row's metadata or a sentence.
   * `plain`: no chip, inherits the surrounding color, for headers, toggles and row titles.
   */
  variant?: 'badge' | 'plain';
  /**
   * Fill the chip with a strong shade of its own color, the way the History
   * graph marks the open thread's branch. `highlightLabel` is read by screen
   * readers and shown in the tooltip, since the fill alone says nothing.
   */
  highlighted?: boolean;
  highlightLabel?: string;
  /**
   * The branch is checked out in a linked worktree: a worktree icon instead of
   * the branch icon, as the History graph's chip shows it.
   */
  inWorktree?: boolean;
  /**
   * Show the full name in a tooltip (default). Off when the chip is the
   * trigger of a card that shows the name itself.
   */
  tooltip?: boolean;
  className?: string;
  /** A list filter's query: the matching part of the name is marked. */
  query?: string;
  /** Mark only exact-case matches of `query` (the search bar's Aa toggle). */
  queryCaseSensitive?: boolean;
  'data-testid'?: string;
}

/**
 * Height of the `xs` chip, in px (not rem). It is the History graph's ref chip
 * height too (`GRAPH_REF_CHIP_HEIGHT_PX`): the graph places each node at the
 * chip's center with px arithmetic, so it must be a whole number of pixels.
 * 15px is every chip's height (`h-chip`, `CHIP_SIZE_PX` in settings-store).
 */
export const BRANCH_CHIP_HEIGHT_PX = 15;

/**
 * The `xs` branch chip: the shadcn badge (rounded pill, `font-medium`, `gap-1`,
 * `px-1.5`, its icon size) at the dense lists' text size, like `LabelBadge`.
 * Shared with the History graph's ref chips (`GraphRefChips`), so a branch
 * looks the same in every list. The chip shrinks and truncates its name,
 * unlike a plain badge (`w-fit shrink-0`). Set `--branch-chip-height`.
 */
export const BRANCH_CHIP_CLASSES = cn(
  badgeVariants({ variant: 'outline', size: 'xs' }),
  // No border: the chip is its fill alone, at the exact height the graph needs.
  'h-[var(--branch-chip-height)] w-auto min-w-0 shrink justify-start border-0 chip-text',
);

const sizeStyles = {
  xs: { icon: ICON_SIZE.chip, text: 'chip-text', badge: BRANCH_CHIP_CLASSES },
  sm: {
    icon: ICON_SIZE.xs,
    text: 'text-xs',
    badge: cn(badgeVariants({ variant: 'outline', size: 'xs' }), 'py-px'),
  },
  md: {
    icon: ICON_SIZE.sm,
    text: 'text-sm',
    badge: badgeVariants({ variant: 'outline', size: 'sm' }),
  },
};

/**
 * The colors of a branch chip, here and in the History graph, from the branch's
 * color in `--branch-color`.
 * - Light themes: a wash of it over the theme's background with the theme's text
 *   (the full color was too heavy there), and the icon in a darker shade of it.
 * - Dark themes: the full color with black text and icon, which every color of
 *   the lane palette is light enough for.
 */
export const BRANCH_CHIP_COLOR_CLASSES = cn(
  'bg-[color:var(--branch-color)] text-black',
  'light-theme:bg-[color:color-mix(in_oklab,var(--branch-color)_40%,hsl(var(--background)))] light-theme:text-secondary-foreground light-theme:[&_svg]:text-[color:color-mix(in_oklab,var(--branch-color)_65%,hsl(var(--secondary-foreground)))]',
);

/**
 * The fill of the highlighted chip (the open thread's branch), in its own hue
 * but at the other end of the scale from the chips around it, so it stands out
 * without a border. Goes after `BRANCH_CHIP_COLOR_CLASSES`, which it replaces.
 * - Light themes: a dark shade of the branch's color with white text and icon.
 * - Dark themes: a near-white tint of it with black text and icon.
 */
export const BRANCH_CHIP_HIGHLIGHT_CLASSES = cn(
  'bg-[color:color-mix(in_oklab,var(--branch-color)_25%,white)] text-black',
  'light-theme:bg-[color:color-mix(in_oklab,var(--branch-color)_50%,black)] light-theme:text-white light-theme:[&_svg]:text-white',
);

/**
 * The highlighted chip's fill as a text color, for what points at the chip (the
 * History graph's arrow, drawn with `currentColor`). Set `--branch-color`.
 */
export const BRANCH_HIGHLIGHT_TEXT_CLASSES =
  'text-[color:color-mix(in_oklab,var(--branch-color)_25%,white)] light-theme:text-[color:color-mix(in_oklab,var(--branch-color)_50%,black)]';

/** The chip's colors, with a fill of its own when it is the highlighted one. */
function branchChipColors(highlighted: boolean) {
  return [BRANCH_CHIP_COLOR_CLASSES, highlighted && BRANCH_CHIP_HIGHLIGHT_CLASSES];
}

/** The values of the CSS variables the classes read: the `xs` chip's height and, for a chip, its branch's color. */
function branchVars(size: keyof typeof sizeStyles, chipBranch: string | null) {
  return {
    height: size === 'xs' ? `${BRANCH_CHIP_HEIGHT_PX}px` : undefined,
    color: chipBranch === null ? undefined : branchColor(chipBranch),
  };
}

/** The classes of one variant: the bare inline row, or the chip of that size. */
function branchVariantClasses(
  variant: 'badge' | 'plain',
  s: (typeof sizeStyles)[keyof typeof sizeStyles],
) {
  if (variant === 'plain') return ['inline-flex min-w-0 items-center gap-1', s.text];
  // `will-change-transform` gives the chip its own layer, which the
  // browser places on a whole pixel. The 14px root makes most row
  // offsets fractional (leading-5 = 17.5px), and without the layer the
  // background and the text round differently: the name sits up to
  // 1px off-center depending on where the row lands.
  return [s.badge, 'w-auto min-w-0 shrink justify-start border-0 will-change-transform'];
}

/** A worktree icon for a branch checked out in a linked worktree, as the History graph's chip. */
function BranchIcon({ inWorktree, sizeClass }: { inWorktree: boolean; sizeClass: string }) {
  return inWorktree ? (
    <FolderGit2 className={cn(sizeClass, 'shrink-0')} aria-hidden="true" />
  ) : (
    <GitBranch className={cn(sizeClass, 'shrink-0')} aria-hidden="true" />
  );
}

/**
 * The one way a git branch name is shown in the UI: branch icon, monospace
 * name truncated to the available width, full name in a tooltip.
 */
export function BranchBadge({
  branch,
  size = 'sm',
  variant = 'badge',
  highlighted = false,
  highlightLabel,
  inWorktree = false,
  tooltip = true,
  className,
  query,
  queryCaseSensitive,
  'data-testid': testId = 'branch-badge',
}: BranchBadgeProps) {
  const s = sizeStyles[size];
  const isChip = variant === 'badge';
  const vars = branchVars(size, isChip ? branch : null);
  // What the highlight means, for screen readers and the tooltip.
  const label = (highlighted && highlightLabel) || null;

  const chip = (
    <span
      className={cn(
        branchVariantClasses(variant, s),
        // A branch name is a literal identifier: monospace.
        'font-mono',
        className,
        // Last, so the branch color wins over a caller's color classes
        // (it used to be an inline style).
        isChip && branchChipColors(highlighted),
      )}
      style={{ '--branch-chip-height': vars.height, '--branch-color': vars.color }}
      data-testid={testId}
      data-highlighted={highlighted || undefined}
    >
      <BranchIcon inWorktree={inWorktree} sizeClass={s.icon} />
      <HighlightText
        text={branch}
        query={query}
        caseSensitive={queryCaseSensitive}
        className="truncate"
      />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
  if (!tooltip) return chip;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent variant="mono">{label ? `${branch} · ${label}` : branch}</TooltipContent>
    </Tooltip>
  );
}
