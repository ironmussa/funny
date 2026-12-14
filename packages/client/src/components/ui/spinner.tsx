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
    /**
     * A spinning one lets the browser skip its content while offscreen, which
     * stops the animation there. The clip margin keeps the corners of an icon
     * that reach past the box while it turns.
     */
    spinning: { true: '[content-visibility:auto] [overflow-clip-margin:8px]', false: '' },
  },
  defaultVariants: { size: 'default', tone: 'current', spinning: true },
});

type SpinnerVariants = VariantProps<typeof spinnerVariants>;
type SpinnerSize = NonNullable<SpinnerVariants['size']>;
type SpinnerTone = NonNullable<SpinnerVariants['tone']>;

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
 *
 * The `<span>` that turns is inside the sized one, which skips its content
 * while offscreen (`content-visibility: auto`). A spinner that turns offscreen
 * still makes the browser produce frames: 49 of them in a transcript's
 * scrolled-out cards kept the main thread of a 50,000-element page about half
 * busy with nothing on screen moving.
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
      <span
        data-slot="spinner-turn"
        className={cn('inline-flex size-full', spinning && 'animate-spin')}
      >
        {/* `size-full!`: an ancestor's `[&_svg]:size-*` (a Button's icon size) is
            more specific than `size-full`, and an svg larger than the box that
            turns makes the spinner rotate off its center. */}
        <Icon aria-hidden="true" className="size-full!" />
      </span>
    </span>
  );
}

export { Spinner };
