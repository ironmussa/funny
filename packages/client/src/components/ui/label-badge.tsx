import type { HTMLAttributes } from 'react';

import { badgeVariants } from '@/components/ui/badge';
import { contrastText, pastelize } from '@/components/ui/project-chip';
import { cn } from '@/lib/utils';

export type LabelBadgeTone = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

/** The app's own tags get a fixed pastel, like a GitHub label color would. */
const TONE_COLORS: Record<LabelBadgeTone, string> = {
  info: '#7CB9E8',
  success: '#A8D5A2',
  warning: '#F9D98C',
  danger: '#F4A4A4',
  neutral: '#C8C8C8',
};

export type LabelBadgeProps = HTMLAttributes<HTMLSpanElement> & {
  /**
   * The chip acts as a button (the caller gives it `onClick`/`role`): it shows
   * a pointer and a focus/hover ring. Used for the issue labels you click to
   * filter by.
   */
  interactive?: boolean;
  /** An interactive chip that is currently on (its filter is applied): a steady ring. */
  active?: boolean;
  /**
   * The outlined chip of the git stats on a light theme, where a color repeated on
   * most rows is too heavy; a dark theme keeps the color.
   */
  grayOnLight?: boolean;
} & (
    | {
        /** Hex color (with or without `#`), e.g. a GitHub label color. Pastelized for the fill. */
        color: string;
        tone?: never;
      }
    | {
        /** A pastel for the app's own tags (worktree Main/Active, factory states). */
        tone: LabelBadgeTone;
        color?: never;
      }
  );

/**
 * Filled tag — the standard look for labels (worktree Main/Active, GitHub
 * issue labels, factory states) in the shadcn badge shape (rounded pill)
 * at the chip size every chip shares (h-chip, px-1.5, chip-text). The fill is the pastelized color (or the tone's
 * pastel) and the text picks black or white for contrast.
 */
export function LabelBadge({
  color,
  tone,
  interactive,
  active,
  grayOnLight,
  className,
  style,
  ...props
}: LabelBadgeProps) {
  const hex = color
    ? color.startsWith('#')
      ? color
      : `#${color}`
    : TONE_COLORS[tone ?? 'neutral'];
  const bg = pastelize(hex);
  return (
    <span
      data-slot="badge"
      className={cn(
        // The shadcn badge shape (rounded pill, font-medium) with its
        // proportions (height ≈ 1.67× and padding ≈ 0.67× the text) at the
        // dense cards' text size; the fill and text color are ours.
        badgeVariants({ variant: 'outline' }),
        'h-chip border-transparent px-1.5 py-0 chip-text leading-none',
        interactive && 'hover:ring-ring/60 cursor-pointer transition-shadow hover:ring-1',
        active && 'ring-ring ring-1',
        'bg-[color:var(--label-bg)] text-[color:var(--label-fg)]',
        grayOnLight &&
          'light-theme:border-border light-theme:bg-transparent light-theme:text-secondary-foreground',
        className,
      )}
      style={{ '--label-bg': bg, '--label-fg': contrastText(bg), ...style }}
      {...props}
    />
  );
}
