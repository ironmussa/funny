import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import * as React from 'react';

import { cn } from '@/lib/utils';

import { useCloseAroundTooltip } from './escape-scope';
import { usePortalContainer } from './portal-container';
import { useTooltipCoverRef } from './tooltip-cover';

const TooltipHoverableContext = React.createContext<boolean | undefined>(undefined);

/**
 * Whether the tooltips below stay closed, because one card around them already
 * says what they would (a thread row's card). Read it with `useTooltipsOff`.
 */
const TooltipsOff = React.createContext(false);

function useTooltipsOff(): boolean {
  return React.useContext(TooltipsOff);
}

type TooltipProviderProps = Omit<
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>,
  'delay' | 'timeout'
> & {
  delay?: number;
  timeout?: number;
  /** Alias for Base UI `delay` (milliseconds before opening). */
  delayDuration?: number;
  /** Alias for Base UI `timeout` (milliseconds before resetting skip-delay). */
  skipDelayDuration?: number;
  /** Alias for Base UI `disableHoverablePopup` on descendant Tooltips. */
  disableHoverableContent?: boolean;
};

function TooltipProvider({
  delay,
  timeout,
  delayDuration,
  skipDelayDuration,
  disableHoverableContent,
  ...props
}: TooltipProviderProps) {
  return (
    <TooltipHoverableContext value={disableHoverableContent}>
      <TooltipPrimitive.Provider
        delay={delay ?? delayDuration}
        timeout={timeout ?? skipDelayDuration}
        {...props}
      />
    </TooltipHoverableContext>
  );
}

function Tooltip({
  disableHoverablePopup,
  disabled,
  onOpenChange,
  ...props
}: React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Root>) {
  const disableFromProvider = React.useContext(TooltipHoverableContext);
  const tooltipsOff = useTooltipsOff();
  const closeAround = useCloseAroundTooltip();
  return (
    <TooltipPrimitive.Root
      disableHoverablePopup={disableHoverablePopup ?? disableFromProvider}
      disabled={disabled || tooltipsOff}
      onOpenChange={(open, details) => {
        onOpenChange?.(open, details);
        if (!open && details.reason === 'escape-key') closeAround(details.event);
      }}
      {...props}
    />
  );
}

function canMatchSelector(target: EventTarget | null): target is Element {
  return !!target && 'matches' in target && typeof target.matches === 'function';
}

type TooltipTriggerProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger> & {
  asChild?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
};

function TooltipTrigger({
  asChild,
  render,
  children,
  onFocusCapture,
  ref,
  ...props
}: TooltipTriggerProps) {
  const resolvedRender =
    render ?? (asChild && React.isValidElement(children) ? children : undefined);
  const resolvedChildren =
    asChild && !render && React.isValidElement(children) ? undefined : children;

  return (
    <TooltipPrimitive.Trigger
      ref={ref}
      render={resolvedRender}
      onFocusCapture={(event) => {
        onFocusCapture?.(event);
        if (event.defaultPrevented || event.isPropagationStopped()) return;
        const target = event.target;
        if (canMatchSelector(target) && !target.matches(':focus-visible')) {
          event.stopPropagation();
        }
      }}
      {...props}
    >
      {resolvedChildren}
    </TooltipPrimitive.Trigger>
  );
}

const TOOLTIP_VARIANT_CLASSES = {
  default: '',
  /** A full identifier (branch, path, hash, test id): monospace, wrapped at any character. */
  mono: 'max-w-[min(32rem,calc(100vw-2rem))] font-mono break-all',
} as const;

type TooltipPositionerProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Positioner>;

type TooltipContentProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Popup> &
  Pick<
    TooltipPositionerProps,
    'anchor' | 'side' | 'align' | 'sideOffset' | 'alignOffset' | 'collisionPadding'
  > & {
    variant?: keyof typeof TOOLTIP_VARIANT_CLASSES;
    ref?: React.Ref<HTMLDivElement>;
  };

function TooltipContent({
  className,
  anchor,
  side,
  align,
  sideOffset = 4,
  alignOffset,
  collisionPadding,
  variant = 'default',
  ref,
  ...props
}: TooltipContentProps) {
  const portalContainer = usePortalContainer();
  const coverRef = useTooltipCoverRef();
  return (
    <TooltipPrimitive.Portal container={portalContainer}>
      <TooltipPrimitive.Positioner
        ref={coverRef}
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        // Hidden once its trigger is scrolled out of its scroller.
        className="z-50 data-anchor-hidden:invisible"
      >
        <TooltipPrimitive.Popup
          ref={ref}
          role="tooltip"
          data-slot="tooltip-content"
          className={cn(
            // The animation is shadcn's stock one (base-nova): fade, zoom from the trigger, slide from its side.
            'tooltip-surface z-50 origin-(--transform-origin) rounded-md border border-tooltip-border bg-tooltip px-2 py-1 text-xs text-tooltip-foreground shadow-md data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
            TOOLTIP_VARIANT_CLASSES[variant],
            className,
          )}
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

/**
 * A hover label for one element: the app's tooltip (themed, animated, scaled with the font size
 * setting) instead of the native `title` attribute. Renders the child alone when there is no label.
 * The child must be one element that accepts a ref and props (a DOM element or a trigger with `asChild`).
 */
function WithTooltip({
  label,
  variant,
  side,
  children,
}: {
  label: React.ReactNode;
  variant?: keyof typeof TOOLTIP_VARIANT_CLASSES;
  side?: TooltipPositionerProps['side'];
  children: React.ReactElement;
}) {
  if (label === null || label === undefined || label === false || label === '') return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent variant={variant} side={side}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
  TooltipsOff,
  useTooltipsOff,
  WithTooltip,
};
