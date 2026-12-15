import { Suspense, type ComponentType, type CSSProperties, type ReactNode } from 'react';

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
 * `/factory`), or over the navigator only beside a thread opened from it
 * (`?left=<view>`, openspec `composed-views`). It is the same element in both
 * cases, so opening or closing a thread only moves its right edge: the board
 * is not mounted again, and its cards are not built again.
 */
export function BoardOverlay({
  mode,
  view: View,
  fillsWindow,
  fallback,
}: {
  mode: BoardViewId;
  view: ComponentType;
  fillsWindow: boolean;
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
}
