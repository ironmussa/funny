import { type ReactNode, useEffect, useRef, useState } from 'react';

import { ResizeHandle, useResizeHandle } from '@/components/ui/resize-handle';

// Named after the first dialog that had it, so the width saved there is kept.
const SIDEBAR_WIDTH_STORAGE_KEY = 'commit-detail-dialog:sidebar-width';
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 600;
const SIDEBAR_DEFAULT_WIDTH = 280;

function useSidebarWidth() {
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
    return Number.isFinite(stored) && stored >= SIDEBAR_MIN_WIDTH && stored <= SIDEBAR_MAX_WIDTH
      ? stored
      : SIDEBAR_DEFAULT_WIDTH;
  });
  const sidebarWidthAtDragStart = useRef(sidebarWidth);
  const { resizing, handlePointerDown, handlePointerMove, handlePointerUp } = useResizeHandle({
    direction: 'horizontal',
    onResizeStart: () => {
      sidebarWidthAtDragStart.current = sidebarWidth;
    },
    onResize: (delta) => {
      const next = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, sidebarWidthAtDragStart.current + delta),
      );
      setSidebarWidth(next);
    },
  });

  useEffect(() => {
    if (resizing) return;
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
  }, [resizing, sidebarWidth]);

  return { sidebarWidth, resizing, handlePointerDown, handlePointerMove, handlePointerUp };
}

/**
 * The file list beside a diff in a dialog (commit, pull request, changes) and
 * the splitter that resizes it. One width for all of them, kept on the device.
 */
export function ResizableFileSidebar({
  testIdPrefix,
  children,
}: {
  testIdPrefix: string;
  children: ReactNode;
}) {
  const { sidebarWidth, resizing, handlePointerDown, handlePointerMove, handlePointerUp } =
    useSidebarWidth();
  return (
    <>
      <div
        className="flex w-[var(--file-sidebar-width)] shrink-0 flex-col"
        style={{ '--file-sidebar-width': `${sidebarWidth}px` }}
        data-testid={`${testIdPrefix}-file-tree`}
      >
        {children}
      </div>
      <ResizeHandle
        direction="horizontal"
        resizing={resizing}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        data-testid={`${testIdPrefix}-sidebar-resize`}
      />
    </>
  );
}
