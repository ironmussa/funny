import {
  Activity,
  memo,
  Suspense,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from 'react';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { RenderProfiler } from '@/components/RenderProfiler';
import {
  CENTER_PANEL_ATTR,
  LEFT_PANEL_ATTR,
  useCenterPanelInset,
} from '@/hooks/use-center-panel-inset';
import { LeftViewScope } from '@/hooks/use-left-view';
import { cn } from '@/lib/utils';
import type { BoardViewId } from '@/lib/views/registry';

/** Marks the navigator column, which a board beside a thread covers. */
export const LEFT_PANEL_PROPS = { [LEFT_PANEL_ATTR]: '' };

/**
 * A board view (the inbox, the kanban board or the factory queue), drawn over
 * the navigator and the center on its own route (`/inbox`, `/kanban`,
 * `/factory`) and under a thread's popup (kanban, factory), or over the
 * navigator only beside a thread opened from it (the inbox; `?left=<view>`,
 * openspec `composed-views`). It is the same element in every case, so opening or closing a thread only moves its right edge: the board
 * is not mounted again, and its cards are not built again.
 */
export const BoardOverlay = memo(function BoardOverlay({
  mode,
  view: View,
  fillsWindow,
  inert = false,
  fallback,
}: {
  mode: BoardViewId;
  view: ComponentType;
  fillsWindow: boolean;
  /** A thread's popup is open over the board: it takes no focus or clicks. */
  inert?: boolean;
  fallback: ReactNode;
}) {
  const [overlayRef, inset] = useCenterPanelInset(
    fillsWindow ? CENTER_PANEL_ATTR : LEFT_PANEL_ATTR,
  );
  // SAFETY: only CSS custom properties, which CSSProperties does not list.
  const insetVars = {
    '--fw-right': `${inset.right}px`,
    '--fw-bottom': `${inset.bottom}px`,
  } as CSSProperties;
  return (
    // It covers the navigator (and the center when it fills the window) only:
    // the thread, the tool panels (review, files, activity), the browser and
    // the terminal stay visible and usable beside it.
    <div
      ref={overlayRef}
      inert={inert}
      className="bg-background absolute top-0 right-[var(--fw-right)] bottom-[var(--fw-bottom)] left-0 z-30 flex overflow-hidden"
      style={insetVars}
    >
      <ErrorBoundary area={`${mode}-board`}>
        <Suspense fallback={fallback}>
          <div
            className={cn('flex h-full w-full min-w-0', !fillsWindow && 'bg-sidebar')}
            data-testid={fillsWindow ? `${mode}-full-window` : `${mode}-sidebar`}
          >
            <LeftViewScope value={mode}>
              <RenderProfiler surface={`${mode}-board`}>
                <View />
              </RenderProfiler>
            </LeftViewScope>
          </div>
        </Suspense>
      </ErrorBoundary>
    </div>
  );
});

/** Every board, in a fixed order so their keys never move. */
const BOARD_IDS: readonly BoardViewId[] = ['inbox', 'kanban', 'factory'];

/**
 * The board views visited so far, each kept mounted under `<Activity>`: only
 * the active one is shown, the others stay hidden with their state and DOM, so
 * going back to a board does not build its cards again (a factory board took
 * 400 ms to 1.5 s to mount). A hidden board runs no effects, so it neither
 * subscribes to stores nor listens to the keyboard until it is shown again.
 * A board is mounted on its first visit only.
 */
export function BoardOverlays({
  active,
  fillsWindow,
  inert = false,
  views,
  fallback,
}: {
  /** The board shown now, if any. */
  active: BoardViewId | null;
  /** Whether the shown board fills the window (else it sits beside a thread). */
  fillsWindow: boolean;
  /** Whether a thread's popup is open over the shown board. */
  inert?: boolean;
  views: Record<BoardViewId, ComponentType>;
  /** Must be stable: it is a prop of the memoized overlays. */
  fallback: ReactNode;
}) {
  // Each visited board with the `fillsWindow` it last had, so a hidden board's
  // props do not change while another board is shown.
  const [visited, setVisited] = useState<Partial<Record<BoardViewId, boolean>>>(() =>
    active ? { [active]: fillsWindow } : {},
  );
  let boards = visited;
  if (active && visited[active] !== fillsWindow) {
    boards = { ...visited, [active]: fillsWindow };
    setVisited(boards);
  }
  return BOARD_IDS.flatMap((board) => {
    const fills = boards[board];
    if (fills === undefined) return [];
    return [
      <Activity key={board} mode={board === active ? 'visible' : 'hidden'}>
        <BoardOverlay
          mode={board}
          view={views[board]}
          fillsWindow={fills}
          inert={inert && board === active}
          fallback={fallback}
        />
      </Activity>,
    ];
  });
}
