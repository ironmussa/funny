import { Toggle as TogglePrimitive } from '@base-ui/react/toggle';
import { ToggleGroup as ToggleGroupPrimitive } from '@base-ui/react/toggle-group';
import { type VariantProps } from 'class-variance-authority';
import * as React from 'react';

import { toggleVariants } from '@/components/ui/toggle';
import { cn } from '@/lib/utils';

const ToggleGroupContext = React.createContext<VariantProps<typeof toggleVariants>>({
  size: 'sm',
  variant: 'default',
});

function ToggleGroup({
  className,
  variant,
  size,
  segmented = false,
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive> &
  VariantProps<typeof toggleVariants> & {
    /** One framed control with the items side by side, no gap between them. */
    segmented?: boolean;
  }) {
  const contextValue = React.useMemo(() => ({ variant, size }), [variant, size]);

  return (
    <ToggleGroupPrimitive
      className={cn(
        'flex items-center justify-center gap-1',
        // The frame takes the size's height, so its border does not add 2px to it.
        segmented && 'gap-0 rounded-md border border-border *:h-full',
        segmented && (size === 'xs' ? 'h-7' : 'h-8'),
        className,
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={contextValue}>{children}</ToggleGroupContext.Provider>
    </ToggleGroupPrimitive>
  );
}
function ToggleGroupItem({
  className,
  children,
  variant,
  size,
  truncate,
  ...props
}: React.ComponentProps<typeof TogglePrimitive> & VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext);

  return (
    <TogglePrimitive
      className={cn(
        toggleVariants({
          variant: variant || context.variant,
          size: size || context.size,
          truncate,
        }),
        className,
      )}
      {...props}
    >
      {children}
    </TogglePrimitive>
  );
}
export { ToggleGroup, ToggleGroupItem };
