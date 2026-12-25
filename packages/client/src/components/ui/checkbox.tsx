import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { CheckIcon, MinusIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * Box and mark per size. `default` (16px) for forms and settings rows; `sm`
 * (14px) and `xs` (12px) for dense lists (file trees, diff lines, run rows).
 */
// Only `default` widens its hit area past the box: in a dense row the wider
// area would take clicks meant for the row (a file name beside the box).
const CHECKBOX_SIZE = {
  default: {
    box: 'size-4 after:absolute after:-inset-x-3 after:-inset-y-2',
    mark: '[&>svg]:size-3.5',
  },
  sm: { box: 'size-3.5', mark: '[&>svg]:size-2.5' },
  xs: { box: 'size-3', mark: '[&>svg]:size-2' },
} as const;

type CheckboxSize = keyof typeof CHECKBOX_SIZE;

function Checkbox({
  className,
  size = 'default',
  indeterminate,
  ...props
}: CheckboxPrimitive.Root.Props & { size?: CheckboxSize }) {
  const sizes = CHECKBOX_SIZE[size];
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      indeterminate={indeterminate}
      className={cn(
        // Base UI renders a span, so `disabled:` never matches: it sets `data-disabled`.
        // Every state has the primary fill (white in dark themes); only the mark differs.
        'peer focus-ring-outset border-primary bg-primary text-primary-foreground group-has-disabled/field:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary relative flex shrink-0 cursor-pointer items-center justify-center rounded-[4px] border transition-colors data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:ring-3',
        sizes.box,
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className={cn('grid place-content-center text-current transition-none', sizes.mark)}
      >
        {indeterminate ? <MinusIcon className="stroke-3" /> : <CheckIcon />}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
