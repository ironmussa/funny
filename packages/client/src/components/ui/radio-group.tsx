import { Radio as RadioPrimitive } from '@base-ui/react/radio';
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group';

import { cn } from '@/lib/utils';

function RadioGroup({
  className,
  density = 'default',
  ...props
}: RadioGroupPrimitive.Props & {
  /** `tight` for rows that are boxes of their own (a question's options). */
  density?: 'default' | 'tight';
}) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn('grid w-full', density === 'tight' ? 'gap-1' : 'gap-2', className)}
      {...props}
    />
  );
}

// Same box, border and fill as the app's Checkbox (primary fill in every state;
// only the mark differs), so a radio and a checkbox side by side match.
function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        'peer border-primary bg-primary text-primary-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 relative flex aspect-square size-4 shrink-0 items-center justify-center rounded-full border transition-colors outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-3',
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center"
      >
        <span className="bg-primary-foreground size-2 rounded-full" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, RadioGroupItem };
