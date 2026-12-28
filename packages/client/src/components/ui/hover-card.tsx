import { PreviewCard as PreviewCardPrimitive } from '@base-ui/react/preview-card';
import * as React from 'react';

import { BrowserOverlayGuard } from '@/lib/browser-overlay-registry';
import { cn } from '@/lib/utils';

import { usePortalContainer } from './portal-container';

interface HoverCardDelayContextValue {
  openDelay?: number;
  closeDelay?: number;
}

const HoverCardDelayContext = React.createContext<HoverCardDelayContextValue>({});

/**
 * The tooltip's surface and text size: both are what the app shows on hover. Its margin is wider,
 * the same on every side: a card holds sections, not one label.
 */
export const HOVER_CARD_SURFACE =
  'tooltip-surface z-50 w-64 rounded-md border border-tooltip-border bg-tooltip p-2.5 text-xs text-tooltip-foreground shadow-md outline-hidden';

type HoverCardProps = React.ComponentPropsWithoutRef<typeof PreviewCardPrimitive.Root> & {
  openDelay?: number;
  closeDelay?: number;
};

function HoverCard({ openDelay, closeDelay, ...props }: HoverCardProps) {
  const delayValue = React.useMemo(() => ({ openDelay, closeDelay }), [openDelay, closeDelay]);
  return (
    <HoverCardDelayContext value={delayValue}>
      <PreviewCardPrimitive.Root {...props} />
    </HoverCardDelayContext>
  );
}

type HoverCardTriggerProps = React.ComponentPropsWithoutRef<typeof PreviewCardPrimitive.Trigger> & {
  asChild?: boolean;
  ref?: React.Ref<HTMLAnchorElement>;
};

function HoverCardTrigger({
  asChild,
  render,
  children,
  delay,
  closeDelay,
  ref,
  ...props
}: HoverCardTriggerProps) {
  const delayCtx = React.useContext(HoverCardDelayContext);
  const resolvedRender =
    render ?? (asChild && React.isValidElement(children) ? children : undefined);
  const resolvedChildren =
    asChild && !render && React.isValidElement(children) ? undefined : children;

  return (
    <PreviewCardPrimitive.Trigger
      ref={ref}
      render={resolvedRender}
      delay={delay ?? delayCtx.openDelay}
      closeDelay={closeDelay ?? delayCtx.closeDelay}
      {...props}
    >
      {resolvedChildren}
    </PreviewCardPrimitive.Trigger>
  );
}

type PreviewCardPositionerProps = React.ComponentPropsWithoutRef<
  typeof PreviewCardPrimitive.Positioner
>;

type HoverCardContentProps = React.ComponentPropsWithoutRef<typeof PreviewCardPrimitive.Popup> &
  Pick<
    PreviewCardPositionerProps,
    'anchor' | 'side' | 'align' | 'sideOffset' | 'alignOffset' | 'collisionPadding'
  > & {
    /**
     * Hide the desktop app's native browser view while the card is open, so the
     * card is never under it (default). Off for a card that opens all the time.
     */
    coversBrowser?: boolean;
    ref?: React.Ref<HTMLDivElement>;
  };

function HoverCardContent({
  className,
  coversBrowser = true,
  anchor,
  side,
  align = 'center',
  sideOffset = 4,
  alignOffset,
  collisionPadding,
  ref,
  ...props
}: HoverCardContentProps) {
  const portalContainer = usePortalContainer();
  return (
    <PreviewCardPrimitive.Portal container={portalContainer}>
      {coversBrowser && <BrowserOverlayGuard />}
      <PreviewCardPrimitive.Positioner
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className="z-50"
      >
        <PreviewCardPrimitive.Popup
          ref={ref}
          className={cn(
            HOVER_CARD_SURFACE,
            'data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-(--transform-origin)',
            className,
          )}
          {...props}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export { HoverCard, HoverCardTrigger, HoverCardContent };
