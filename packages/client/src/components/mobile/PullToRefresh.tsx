import { ArrowDown } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { cn } from '@/lib/utils';

type Edge = 'top' | 'bottom';
/** `ready`: letting go now refreshes. */
type Phase = 'idle' | 'pulling' | 'ready' | 'refreshing';

/** A finger moves this far before its direction is read. */
const SLOP_PX = 4;
/** The content follows the finger at half its speed, up to a limit. */
const RESISTANCE = 0.5;
const MAX_OFFSET_PX = 96;
const READY_OFFSET_PX = 56;
/** Where the content rests while it refreshes: room for the indicator (`h-12`). */
const REFRESHING_OFFSET_PX = 48;
/** An answer that comes at once still shows that something was refreshed. */
const MIN_REFRESH_MS = 500;

/** Whether nothing between `target` and `root` can still scroll towards `edge`. */
function isAtEdge(target: EventTarget | null, root: HTMLElement, edge: Edge): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    const hidden = node.scrollHeight - node.clientHeight;
    if (hidden > 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
      const left = edge === 'top' ? node.scrollTop : hidden - node.scrollTop;
      if (left > 1) return false;
    }
    node = node.parentElement;
  }
  return true;
}

/** Follows one finger and moves `content` with it; answers what the indicator shows. */
function usePull(edge: Edge, onRefresh: () => Promise<void>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const refresh = useStableCallback(() =>
    Promise.allSettled([
      onRefresh(),
      new Promise((resolve) => setTimeout(resolve, MIN_REFRESH_MS)),
    ]),
  );

  useEffect(() => {
    const root = rootRef.current;
    const content = contentRef.current;
    if (!root || !content) return;
    // Towards the content, away from the edge.
    const sign = edge === 'top' ? 1 : -1;
    let start: { x: number; y: number } | null = null;
    let pulling = false;
    let refreshing = false;
    let offset = 0;

    const moveTo = (next: number, animate: boolean) => {
      offset = next;
      content.style.transition = animate ? 'transform 200ms ease-out' : 'none';
      // No transform at rest: it would become the frame of any fixed element inside.
      content.style.transform = next === 0 ? '' : `translateY(${sign * next}px)`;
    };
    const onStart = (event: TouchEvent) => {
      start = null;
      if (refreshing || pulling || event.touches.length !== 1) return;
      // A finger that drags a text selection is not pulling.
      if (window.getSelection()?.isCollapsed === false) return;
      if (!isAtEdge(event.target, root, edge)) return;
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    };
    const onMove = (event: TouchEvent) => {
      if (!start) return;
      if (event.touches.length !== 1) return settle();
      const dx = event.touches[0].clientX - start.x;
      const pulled = (event.touches[0].clientY - start.y) * sign;
      if (!pulling) {
        if (Math.max(Math.abs(dx), Math.abs(pulled)) < SLOP_PX) return;
        // The other way, sideways, or a scroll the browser already took.
        if (pulled <= Math.abs(dx) || !event.cancelable) {
          start = null;
          return;
        }
        pulling = true;
      }
      event.preventDefault();
      moveTo(Math.min(MAX_OFFSET_PX, Math.max(0, pulled - SLOP_PX) * RESISTANCE), false);
      setPhase(offset >= READY_OFFSET_PX ? 'ready' : 'pulling');
    };
    /** Lets go without refreshing. */
    const settle = () => {
      start = null;
      if (!pulling) return;
      pulling = false;
      moveTo(0, true);
      setPhase('idle');
    };
    const onEnd = () => {
      if (!pulling || offset < READY_OFFSET_PX) return settle();
      start = null;
      pulling = false;
      refreshing = true;
      moveTo(REFRESHING_OFFSET_PX, true);
      setPhase('refreshing');
      void refresh().then(() => {
        refreshing = false;
        moveTo(0, true);
        setPhase('idle');
      });
    };

    root.addEventListener('touchstart', onStart, { passive: true });
    // Not passive: a pull keeps the browser from bouncing the page.
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', onEnd);
    root.addEventListener('touchcancel', settle);
    return () => {
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', settle);
    };
  }, [edge, refresh]);

  return { rootRef, contentRef, phase };
}

interface Props {
  /** The edge the content is pulled away from: `top` for a list, `bottom` for a chat. */
  edge?: Edge;
  onRefresh: () => Promise<void>;
  /** Classes of the box around the content. */
  className?: string;
  children: ReactNode;
}

/** Pulling the content past its edge with a finger, as in a feed, refreshes it. */
export function PullToRefresh({ edge = 'top', onRefresh, className, children }: Props) {
  const { t } = useTranslation();
  const { rootRef, contentRef, phase } = usePull(edge, onRefresh);
  const pointsUp = (edge === 'top') === (phase === 'ready');

  return (
    <div
      ref={rootRef}
      data-testid="pull-to-refresh"
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {phase !== 'idle' && (
        <div
          role="status"
          data-testid="pull-to-refresh-indicator"
          data-phase={phase}
          className={cn(
            'text-muted-foreground absolute inset-x-0 flex h-12 items-center justify-center gap-2 text-sm',
            edge === 'top' ? 'top-0' : 'bottom-0',
          )}
        >
          {phase === 'refreshing' ? (
            <Spinner />
          ) : (
            <ArrowDown
              className={cn('icon-base transition-transform', pointsUp && 'rotate-180')}
              aria-hidden="true"
            />
          )}
          {t(`pullToRefresh.${phase}`)}
        </div>
      )}
      <div ref={contentRef} className={cn('flex min-h-0 flex-1 flex-col', className)}>
        {children}
      </div>
    </div>
  );
}
