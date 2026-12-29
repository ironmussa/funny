import { Toast } from '@base-ui/react/toast';
import { Check, ChevronDown, Info, OctagonX, TriangleAlert, X } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useBrowserOverlayCover } from '@/lib/browser-overlay-registry';
import { cn } from '@/lib/utils';

type ToastVariant = 'default' | 'success' | 'error' | 'warning' | 'info' | 'loading';

export interface ToastActionOptions {
  label: React.ReactNode;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export interface ToastOptions {
  id?: string | number;
  description?: React.ReactNode;
  duration?: number;
  action?: ToastActionOptions;
  onClose?: () => void;
}

/**
 * `top` is the phone's: under the header, clear of the composer, and small. A toast is one line
 * there until a tap opens the whole message, and how long it stays depends on what it says.
 */
type ToasterPosition = 'bottom-right' | 'top';

interface ToasterProps {
  position?: ToasterPosition;
  duration?: number;
}

const toastManager = Toast.createToastManager();

function resolveTimeout(duration: number | undefined): number | undefined {
  if (duration === undefined) return undefined;
  if (duration === Infinity || !Number.isFinite(duration)) return 0;
  return duration;
}

const PHONE_SUCCESS_TIMEOUT = 2500;
const PHONE_ACTION_TIMEOUT = 8000;

/** Whether the mounted Toaster is the phone's; `toast()` is called from outside React. */
let phoneToasterMounted = false;

/** How long a toast stays: the caller's duration, else the phone's, else the Toaster's. */
function timeoutFor(type: ToastVariant, options: ToastOptions | undefined): number | undefined {
  const requested = resolveTimeout(options?.duration);
  if (requested !== undefined || !phoneToasterMounted) return requested;
  if (options?.action) return PHONE_ACTION_TIMEOUT;
  return type === 'success' ? PHONE_SUCCESS_TIMEOUT : undefined;
}

function addToast(type: ToastVariant, title: React.ReactNode, options?: ToastOptions): string {
  return toastManager.add({
    id: options?.id !== undefined ? String(options.id) : undefined,
    title,
    description: options?.description,
    type,
    timeout: timeoutFor(type, options),
    priority: type === 'error' ? 'high' : 'low',
    onClose: options?.onClose,
    actionProps: options?.action
      ? {
          children: options.action.label,
          onClick: options.action.onClick,
        }
      : undefined,
  });
}

function toastCallable(title: React.ReactNode, options?: ToastOptions): string {
  return addToast('default', title, options);
}

const toast = Object.assign(toastCallable, {
  success: (title: React.ReactNode, options?: ToastOptions) => addToast('success', title, options),
  error: (title: React.ReactNode, options?: ToastOptions) => addToast('error', title, options),
  info: (title: React.ReactNode, options?: ToastOptions) => addToast('info', title, options),
  warning: (title: React.ReactNode, options?: ToastOptions) => addToast('warning', title, options),
  loading: (title: React.ReactNode, options?: ToastOptions) => addToast('loading', title, options),
  dismiss: (id?: string | number) => {
    toastManager.close(id !== undefined ? String(id) : undefined);
  },
});

const VIEWPORT_POSITION_CLASSES: Record<ToasterPosition, string> = {
  'bottom-right': 'bottom-4 sm:right-4 sm:left-auto sm:mx-0 sm:w-full',
  // 8px under the phone's header (`MobileHeader`), below the notch.
  top: 'top-[calc(env(safe-area-inset-top)+max(3.5rem,56px)+8px)]',
};

/**
 * The stack of shadcn's Base UI toast (`base-nova/toast`): the newest in front, the ones behind
 * peeking out, all spread while hovered or touched. The classes for a swiped, ending toast are
 * what throws it out of the screen: Base UI drops its own transform when the finger lets go.
 */
const STACK_CLASSES = cn(
  '[--gap:0.75rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.1)))] [--shrink:calc(1-var(--scale))]',
  'h-(--height) [transition:transform_500ms_cubic-bezier(0.22,1,0.36,1),opacity_500ms,height_150ms]',
  "after:absolute after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
  'data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]',
  'data-limited:opacity-0',
  'data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]',
  'data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]',
  'data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]',
  'data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]',
  'data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]',
  'data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]',
  'data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]',
  'data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]',
);

/** The side the stack grows from and enters by. shadcn has the bottom one; `top` mirrors it. */
const STACK_POSITION_CLASSES: Record<ToasterPosition, string> = {
  'bottom-right': cn(
    'bottom-0 origin-bottom after:top-full',
    '[--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]',
    '[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--peek))-(var(--shrink)*var(--height))))_scale(var(--scale))]',
    'data-starting-style:[transform:translateY(150%)]',
    '[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(150%)]',
  ),
  top: cn(
    'top-0 origin-top after:bottom-full',
    '[--offset-y:calc(var(--toast-offset-y)+calc(var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))]',
    '[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--peek))+(var(--shrink)*var(--height))))_scale(var(--scale))]',
    'data-starting-style:[transform:translateY(-150%)] data-starting-style:opacity-0',
    '[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(-150%)] data-ending-style:opacity-0',
  ),
};

function ToastIcon({ type }: { type: string | undefined }) {
  switch (type) {
    case 'success':
      return <Check className="icon-base text-foreground shrink-0" aria-hidden="true" />;
    case 'info':
      return <Info className="icon-base text-foreground shrink-0" aria-hidden="true" />;
    case 'warning':
      return <TriangleAlert className="icon-base text-foreground shrink-0" aria-hidden="true" />;
    case 'error':
      return <OctagonX className="icon-base text-destructive shrink-0" aria-hidden="true" />;
    case 'loading':
      return <Spinner size="base" tone="muted" aria-hidden="true" />;
    default:
      return null;
  }
}

const TOAST_CLASSES =
  'group/toast bg-popover text-popover-foreground border-border pointer-events-auto absolute right-0 z-[calc(1000-var(--toast-index))] w-full touch-none border shadow-lg select-none will-change-transform';

const CONTENT_CLASSES =
  'flex h-full overflow-hidden transition-opacity duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] data-behind:opacity-0 data-expanded:opacity-100';

function DesktopToast({ item }: { item: Toast.Root.ToastObject }) {
  return (
    <Toast.Root
      toast={item}
      swipeDirection={['down', 'right']}
      data-slot="toast"
      className={cn(
        TOAST_CLASSES,
        'rounded-2xl',
        STACK_CLASSES,
        STACK_POSITION_CLASSES['bottom-right'],
      )}
    >
      <Toast.Content
        data-slot="toast-content"
        className={cn(CONTENT_CLASSES, 'items-center gap-3 p-4')}
      >
        <ToastIcon type={item.type} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {/* Clamped: a message can be a git hook's whole output. */}
          <Toast.Title
            data-slot="toast-title"
            className="line-clamp-4 text-sm font-medium break-words"
          />
          <Toast.Description
            data-slot="toast-description"
            className="text-muted-foreground line-clamp-4 text-sm break-words whitespace-pre-line"
          />
        </div>
        <Toast.Action
          data-slot="toast-action"
          data-testid="toast-action"
          render={<Button variant="outline" size="sm" />}
          className="shrink-0"
        />
        <Toast.Close
          data-slot="toast-close"
          data-testid="toast-close"
          aria-label="Close"
          render={<Button variant="ghost" size="icon-sm" />}
          className="text-muted-foreground hover:text-foreground relative shrink-0 after:absolute after:-inset-2 after:content-['']"
        >
          <X aria-hidden="true" />
        </Toast.Close>
      </Toast.Content>
    </Toast.Root>
  );
}

/** One line that a tap opens into the whole message. */
function PhoneToast({ item }: { item: Toast.Root.ToastObject }) {
  const { update } = Toast.useToastManager();
  const [open, setOpen] = React.useState(false);
  const [scrolls, setScrolls] = React.useState(false);
  const textRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const text = textRef.current;
    if (open && text) setScrolls(text.scrollHeight > text.clientHeight);
  }, [open]);

  const expand = (event: React.MouseEvent<HTMLElement>) => {
    const onButton = event.target instanceof Element && event.target.closest('button');
    if (open || onButton || item.transitionStatus === 'ending') return;
    setOpen(true);
    // Someone is reading it: it stays until they close it.
    update(item.id, { timeout: 0 });
  };

  return (
    <Toast.Root
      toast={item}
      swipeDirection={['up', 'left', 'right']}
      onClick={expand}
      data-slot="toast"
      data-testid="toast-phone"
      data-open={open}
      className={cn(TOAST_CLASSES, 'rounded-xl', STACK_CLASSES, STACK_POSITION_CLASSES.top)}
    >
      <Toast.Content
        data-slot="toast-content"
        className={cn(
          CONTENT_CLASSES,
          'min-h-touch gap-2 px-3 py-2',
          open ? 'items-start' : 'items-center',
        )}
      >
        <ToastIcon type={item.type} />
        <div
          ref={textRef}
          // A message longer than the box is scrolled by a drag on it, not thrown.
          data-base-ui-swipe-ignore={open && scrolls ? '' : undefined}
          className={cn('min-w-0 flex-1', open && 'max-h-[50dvh] touch-pan-y overflow-y-auto')}
        >
          <Toast.Title
            data-slot="toast-title"
            className={cn('text-base leading-snug font-medium', open ? 'break-words' : 'truncate')}
          />
          <Toast.Description
            data-slot="toast-description"
            className={
              open
                ? 'text-muted-foreground mt-1 text-sm break-words whitespace-pre-line'
                : 'sr-only'
            }
          />
        </div>
        {!open && item.description && (
          <ChevronDown className="icon-xs text-muted-foreground shrink-0" aria-hidden="true" />
        )}
        <Toast.Action
          data-slot="toast-action"
          data-testid="toast-action"
          render={<Button variant="outline" size="sm" />}
          className="touch-target relative shrink-0"
        />
        {open && (
          <Toast.Close
            data-slot="toast-close"
            data-testid="toast-close"
            aria-label="Close"
            render={<Button variant="ghost" size="icon-sm" />}
            className="text-muted-foreground touch-target relative shrink-0"
          >
            <X aria-hidden="true" />
          </Toast.Close>
        )}
      </Toast.Content>
    </Toast.Root>
  );
}

function ToastList({ position }: { position: ToasterPosition }) {
  const { toasts } = Toast.useToastManager();
  useBrowserOverlayCover(toasts.length > 0);
  const onPhone = position === 'top';
  React.useEffect(() => {
    if (!onPhone) return;
    phoneToasterMounted = true;
    return () => {
      phoneToasterMounted = false;
    };
  }, [onPhone]);

  const Item = onPhone ? PhoneToast : DesktopToast;
  return toasts.map((item) => <Item key={item.id} item={item} />);
}

function Toaster({ position = 'bottom-right', duration = 5000 }: ToasterProps) {
  return (
    <Toast.Provider toastManager={toastManager} timeout={duration}>
      <Toast.Portal>
        <Toast.Viewport
          data-slot="toast-viewport"
          className={cn(
            'pointer-events-none fixed inset-x-4 z-[100] mx-auto w-auto max-w-sm outline-none',
            VIEWPORT_POSITION_CLASSES[position],
          )}
        >
          <ToastList position={position} />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

export { toast, Toaster };
