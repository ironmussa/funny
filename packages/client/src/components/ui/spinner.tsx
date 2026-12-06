import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2Icon } from 'lucide-react';

import { cn } from '@/lib/utils';

const spinnerVariants = cva('inline-flex shrink-0 animate-spin', {
  variants: {
    /** The icon scale: `xs` beside `text-xs`, `sm` beside `text-sm`, and so on. */
    size: {
      xs: 'icon-xs',
      sm: 'icon-sm',
      base: 'icon-base',
      default: 'size-4',
    },
    tone: {
      /** The surrounding text color. */
      current: '',
      muted: 'text-muted-foreground',
      info: 'text-status-info',
      primary: 'text-primary',
    },
  },
  defaultVariants: { size: 'default', tone: 'current' },
});

export type SpinnerSize = NonNullable<VariantProps<typeof spinnerVariants>['size']>;

/**
 * A spinning loader.
 *
 * Changed from the shadcn original: the animation is on a wrapping `<span>`,
 * not on the icon. A transform animated on an `<svg>` element does not run on
 * the compositor in Chrome, so each spinner repainted the whole page on every
 * frame (about a third of the main thread with two of them in the grid).
 */
function Spinner({
  className,
  size,
  tone,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof spinnerVariants>) {
  return (
    <span
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn(spinnerVariants({ size, tone }), className)}
      {...props}
    >
      <Loader2Icon aria-hidden="true" className="size-full" />
    </span>
  );
}

export { Spinner };
