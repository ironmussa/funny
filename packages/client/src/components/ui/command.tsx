import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-react';
import * as React from 'react';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

function Command({
  className,
  outlined = false,
  ref,
  ...props
}: React.ComponentPropsWithoutRef<typeof CommandPrimitive> & {
  ref?: React.Ref<React.ComponentRef<typeof CommandPrimitive>>;
  /** A framed picker laid inline in a dialog rather than in its own popover. */
  outlined?: boolean;
}) {
  return (
    <CommandPrimitive
      ref={ref}
      className={cn(
        'flex h-full w-full flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground',
        outlined && 'border',
        className,
      )}
      {...props}
    />
  );
}
type CommandPrimitiveProps = React.ComponentPropsWithoutRef<typeof CommandPrimitive>;

function CommandDialog({
  children,
  onCloseAutoFocus,
  shouldFilter,
  filter,
  value,
  defaultValue,
  onValueChange,
  onClickCapture,
  onKeyDownCapture,
  ...props
}: React.ComponentProps<typeof Dialog> & {
  onCloseAutoFocus?: (e: Event) => void;
  shouldFilter?: CommandPrimitiveProps['shouldFilter'];
  filter?: CommandPrimitiveProps['filter'];
  value?: CommandPrimitiveProps['value'];
  defaultValue?: CommandPrimitiveProps['defaultValue'];
  onValueChange?: CommandPrimitiveProps['onValueChange'];
  onClickCapture?: React.MouseEventHandler<HTMLDivElement>;
  onKeyDownCapture?: React.KeyboardEventHandler<HTMLDivElement>;
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="top-[20%] translate-y-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <Command
          shouldFilter={shouldFilter}
          filter={filter}
          value={value}
          defaultValue={defaultValue}
          onValueChange={onValueChange}
          onClickCapture={onClickCapture}
          onKeyDownCapture={onKeyDownCapture}
          className="**:[[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:font-medium **:[[cmdk-input]]:h-12 **:[[cmdk-item]]:px-2 **:[[cmdk-item]]:py-1.5"
        >
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function CommandInput({
  className,
  textSize = 'default',
  variant = 'default',
  ref,
  ...props
}: Omit<React.ComponentPropsWithoutRef<typeof CommandPrimitive.Input>, 'size'> & {
  ref?: React.Ref<React.ComponentRef<typeof CommandPrimitive.Input>>;
  /** `xs` for pickers inside dense popovers. */
  textSize?: 'default' | 'xs';
  /** `field`: a framed shadcn Input instead of the borderless palette header. */
  variant?: 'default' | 'field';
}) {
  if (variant === 'field') {
    return (
      <div className="p-1 pb-2" cmdk-input-wrapper="">
        <div className="relative">
          <Search className="icon-sm text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" />
          <CommandPrimitive.Input ref={ref} asChild {...props}>
            <Input
              inset="icon"
              textSize={textSize === 'xs' ? 'xs' : 'default'}
              className={className}
            />
          </CommandPrimitive.Input>
        </div>
      </div>
    );
  }
  return (
    <div className="border-border flex items-center border-b px-3" cmdk-input-wrapper="">
      <Search className="icon-base mr-2 shrink-0 opacity-50" />
      <CommandPrimitive.Input
        ref={ref}
        className={cn(
          'flex h-11 w-full rounded-md bg-transparent py-3 text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50',
          textSize === 'xs' && 'text-xs',
          className,
        )}
        {...props}
      />
    </div>
  );
}
function CommandList({
  className,
  ref,
  ...props
}: React.ComponentPropsWithoutRef<typeof CommandPrimitive.List> & {
  ref?: React.Ref<React.ComponentRef<typeof CommandPrimitive.List>>;
}) {
  return (
    <CommandPrimitive.List
      ref={ref}
      className={cn('max-h-[300px] overflow-y-auto overflow-x-hidden', className)}
      {...props}
    />
  );
}
const CommandEmpty = React.forwardRef<
  React.ComponentRef<typeof CommandPrimitive.Empty>,
  React.ComponentPropsWithoutRef<typeof CommandPrimitive.Empty> & {
    /** `xs` for pickers inside dense popovers. */
    textSize?: 'default' | 'xs';
  }
>(({ className, textSize = 'default', ...props }, ref) => (
  <CommandPrimitive.Empty
    ref={ref}
    className={cn(
      'text-muted-foreground py-6 text-center text-sm',
      textSize === 'xs' && 'py-3 text-xs',
      className,
    )}
    {...props}
  />
));
CommandEmpty.displayName = CommandPrimitive.Empty.displayName;

function CommandGroup({
  className,
  ref,
  ...props
}: React.ComponentPropsWithoutRef<typeof CommandPrimitive.Group> & {
  ref?: React.Ref<React.ComponentRef<typeof CommandPrimitive.Group>>;
}) {
  return (
    <CommandPrimitive.Group
      ref={ref}
      className={cn(
        'overflow-hidden p-1 text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}
function CommandItem({
  className,
  textSize = 'default',
  ref,
  ...props
}: React.ComponentPropsWithoutRef<typeof CommandPrimitive.Item> & {
  ref?: React.Ref<React.ComponentRef<typeof CommandPrimitive.Item>>;
  /** `xs` for pickers inside dense popovers. */
  textSize?: 'default' | 'xs';
}) {
  return (
    <CommandPrimitive.Item
      ref={ref}
      className={cn(
        'relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50',
        textSize === 'xs' && 'text-xs',
        className,
      )}
      {...props}
    />
  );
}
export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
};
