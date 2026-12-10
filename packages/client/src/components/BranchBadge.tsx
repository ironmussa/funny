import { FolderGit2, GitBranch } from 'lucide-react';

import { badgeVariants } from '@/components/ui/badge';
import { HighlightText } from '@/components/ui/highlight-text';
import { contrastText, darkenHex } from '@/components/ui/project-chip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { branchColor } from '@/lib/graph-colors';
import { cn, ICON_SIZE } from '@/lib/utils';

interface BranchBadgeProps {
  branch: string;
  size?: 'xs' | 'sm' | 'md';
  /**
   * `badge` (default): pastel chip in the branch's History graph color (`branchColor`), for a
   * branch inside a row's metadata or a sentence.
   * `plain`: no chip, inherits the surrounding color, for headers, toggles and row titles.
   */
  variant?: 'badge' | 'plain';
  /**
   * Outline the chip in a darker shade of its own color, the way the History
   * graph marks the open thread's branch. `highlightLabel` is read by screen
   * readers and shown in the tooltip, since the outline alone says nothing.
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
  // No border: the badge's transparent 1px border shows the fill around the
  // inset outline of the highlighted chip (a light rim outside the ring).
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

const BRANCH_COLOR_CLASSES =
  'bg-[color:var(--branch-badge-bg)] text-[color:var(--branch-badge-fg)]';
// Inset, like the History chip's outline: an outer ring is clipped by rows
// that cut at the chip's exact height.
const BRANCH_OUTLINE_CLASS = '[box-shadow:inset_0_0_0_1.5px_var(--branch-badge-outline)]';

/** Classes that read the branch color variables set in the chip's style. */
function branchColorClasses(bg: string | undefined, outlined: boolean) {
  if (!bg) return undefined;
  return outlined ? [BRANCH_COLOR_CLASSES, BRANCH_OUTLINE_CLASS] : BRANCH_COLOR_CLASSES;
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

/** The values of the chip's CSS variables (height and branch colors), read by its classes. */
function branchChipVars(isXs: boolean, bg: string | undefined, outlined: boolean) {
  return {
    height: isXs ? `${BRANCH_CHIP_HEIGHT_PX}px` : undefined,
    fg: bg ? contrastText(bg) : undefined,
    outline: outlined && bg ? darkenHex(bg, 0.35) : undefined,
  };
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
  const bg = variant === 'badge' ? branchColor(branch) : undefined;
  const outlined = highlighted && !!bg;
  const chipVars = branchChipVars(size === 'xs', bg, outlined);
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
        branchColorClasses(bg, outlined),
      )}
      style={{
        '--branch-chip-height': chipVars.height,
        '--branch-badge-bg': bg,
        '--branch-badge-fg': chipVars.fg,
        '--branch-badge-outline': chipVars.outline,
      }}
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
