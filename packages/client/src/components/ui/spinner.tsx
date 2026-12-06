import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2Icon, type LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

const spinnerVariants = cva('inline-flex shrink-0', {
  variants: {
    /** The icon scale (`xs` beside `text-xs`, and so on) or a fixed size. */
    size: {
      xs: 'icon-xs',
      sm: 'icon-sm',
      base: 'icon-base',
      '3': 'size-3',
      '3.5': 'size-3.5',
      default: 'size-4',
      '6': 'size-6',
      /** The caller's `className` sizes it. */
      none: '',
    },
    tone: {
      /** The surrounding text color. */
      current: '',
      muted: 'text-muted-foreground',
      subtle: 'text-muted-foreground/70',
      dimmed: 'opacity-70',
      info: 'text-status-info',
      pending: 'text-status-pending',
      success: 'text-status-success',
      primary: 'text-primary',
      /** A thread whose agent is working. */
      running: 'text-thread-icon-running',
    },
    spinning: { true: 'animate-spin', false: '' },
  },
  defaultVariants: { size: 'default', tone: 'current', spinning: true },
});

type SpinnerVariants = VariantProps<typeof spinnerVariants>;
export type SpinnerSize = NonNullable<SpinnerVariants['size']>;
export type SpinnerTone = NonNullable<SpinnerVariants['tone']>;

interface SpinnerProps extends React.ComponentProps<'span'> {
  size?: SpinnerSize;
  tone?: SpinnerTone;
  /** The icon that turns. A refresh button passes its own. */
  icon?: LucideIcon;
  /** `false` shows the icon still: a refresh button that is not loading. */
  spinning?: boolean;
}

/**
 * A spinning loader.
 *
 * Changed from the shadcn original: the animation is on a wrapping `<span>`,
 * not on the icon. A transform animated on an `<svg>` element does not run on
 * the compositor in Chrome, so each spinner repainted the whole page on every
 * frame (about a third of the main thread with two of them in the grid).
 * Every spinning icon goes through this component for that reason.
 */
function Spinner({
  className,
  size,
  tone,
  icon: Icon = Loader2Icon,
  spinning = true,
  ...props
}: SpinnerProps) {
  const status = spinning
    ? ({ role: 'status', 'aria-label': 'Loading' } as const)
    : ({ 'aria-hidden': true } as const);
  return (
    <span
      data-slot="spinner"
      {...status}
      className={cn(spinnerVariants({ size, tone, spinning }), className)}
      {...props}
    >
      <Icon aria-hidden="true" className="size-full" />
    </span>
  );
}

export { Spinner };
