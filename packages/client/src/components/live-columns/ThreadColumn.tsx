import { draggable } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { X, GripVertical } from 'lucide-react';
import {
  type ComponentProps,
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { type MessageStreamHandle } from '@/components/thread/MessageStream';
import { OffscreenRowSkippingContext } from '@/components/thread/offscreen-row-skipping-context';
import { ProjectHeader } from '@/components/thread/ProjectHeader';
import { ThreadConversation } from '@/components/thread/ThreadConversation';
import { ThreadSearchBar } from '@/components/thread/ThreadSearchBar';
import { ThreadStatusPin } from '@/components/thread/ThreadStatusPin';
import { LoadingState } from '@/components/ui/loading-state';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useThreadSearchState } from '@/hooks/use-thread-search';
import { createClientLogger } from '@/lib/client-logger';
import { setDashedDragPreview } from '@/lib/drag-preview';
import { isThreadSearchShortcut } from '@/lib/thread-search-shortcut';
import { cn } from '@/lib/utils';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { useGridColumnFocus } from './grid-thread-opener';

const log = createClientLogger('ThreadColumn');

/** How long a focus request from the thread list is kept before it is consumed. */
const GRID_COLUMN_FOCUS_MS = 600;

type OpenLightboxFn = (images: { src: string; alt: string }[], index: number) => void;

interface Props {
  threadId: string;
  cellIndex: number;
  /** The only thread in the grid: it needs no border to show that it is the selected one. */
  alone?: boolean;
  onRemove?: (cellIndex: number) => void;
  onOpenLightbox?: OpenLightboxFn;
}

/** Makes the column draggable by its header; true while it is dragged. */
function useColumnDrag(
  columnRef: RefObject<HTMLDivElement | null>,
  dragHandleRef: RefObject<HTMLDivElement | null>,
  threadId: string,
  loading: boolean,
): boolean {
  const [isDragging, setIsDragging] = useState(false);
  // `loading`: the column and its handle mount once the thread's payload is there.
  useEffect(() => {
    const el = columnRef.current;
    const handle = dragHandleRef.current;
    if (!el || !handle) return;
    return draggable({
      element: handle,
      getInitialData: () => ({
        type: 'grid-thread',
        threadId,
      }),
      onGenerateDragPreview: ({ nativeSetDragImage }) =>
        setDashedDragPreview({ nativeSetDragImage, source: el }),
      onDragStart: () => setIsDragging(true),
      onDrop: () => setIsDragging(false),
    });
  }, [columnRef, dragHandleRef, threadId, loading]);
  return isDragging;
}

/** Whether the search shortcut is this column's: the focus is inside it, or the pointer over it. */
function columnClaimsShortcut(root: HTMLElement, hovered: boolean): boolean {
  const focusInside = document.activeElement ? root.contains(document.activeElement) : false;
  return focusInside || hovered;
}

/**
 * Per-column search: Ctrl+F opens search for the column under focus or
 * pointer hover. Mirrors ThreadChatView but scoped so only one column
 * claims the shortcut. stopImmediatePropagation prevents siblings from
 * also opening, and the browser's default find is preempted.
 */
function useColumnSearchShortcut(
  columnRef: RefObject<HTMLDivElement | null>,
  isHoveredRef: RefObject<boolean>,
  threadId: string,
  setSearchOpen: (open: boolean) => void,
): void {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!isThreadSearchShortcut(e)) return;
      const root = columnRef.current;
      if (!root || !columnClaimsShortcut(root, isHoveredRef.current)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      log.info({ threadId }, 'shortcut.grid_thread_search');
      setSearchOpen(true);
      const input = root.querySelector<HTMLInputElement>(
        `[data-testid="grid-search-${threadId}-input"]`,
      );
      if (input) requestAnimationFrame(() => input.focus());
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [columnRef, isHoveredRef, threadId, setSearchOpen]);
}

/**
 * Opened from the thread list: put the cursor in this column's prompt. The
 * prompt mounts with the conversation, a few frames after the payload loads,
 * so look for it for a short while. The request is cleared afterwards
 * (nonce-guarded, so a newer one survives).
 */
function useColumnFocusRequest(
  columnRef: RefObject<HTMLDivElement | null>,
  threadId: string,
  loading: boolean,
): void {
  const focusRequest = useGridColumnFocus((s) =>
    s.request?.threadId === threadId ? s.request : null,
  );
  const requestNonce = focusRequest && !loading ? focusRequest.nonce : null;
  useEffect(() => {
    if (requestNonce === null) return;
    log.info({ threadId }, 'grid.focus_column');
    const deadline = performance.now() + 1000;
    let frame = 0;
    const focusPrompt = () => {
      const editor = columnRef.current?.querySelector<HTMLElement>('[data-testid="prompt-editor"]');
      if (editor) editor.focus();
      else if (performance.now() < deadline) frame = requestAnimationFrame(focusPrompt);
    };
    frame = requestAnimationFrame(focusPrompt);
    const timer = setTimeout(
      () => useGridColumnFocus.getState().consume(requestNonce),
      GRID_COLUMN_FOCUS_MS,
    );
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [columnRef, requestNonce, threadId]);
}

/**
 * Grid selection: the global right pane (and the share dialog) act on the
 * selected thread. Any pointer-down inside the column selects it (capture
 * phase, so inner handlers can't swallow it). `marked`: the selection is
 * shown, which it is not for the only column of the grid.
 */
function useColumnSelection(threadId: string, alone: boolean) {
  const isSelected = useUIStore((s) => s.gridSelectedThreadId === threadId);
  const setGridSelectedThreadId = useUIStore((s) => s.setGridSelectedThreadId);
  const selectThisColumn = useCallback(() => {
    setGridSelectedThreadId(threadId);
  }, [setGridSelectedThreadId, threadId]);
  return { isSelected, marked: isSelected && !alone, selectThisColumn };
}

/**
 * Register for WS updates; fetch + unregister on unmount. The register
 * call anchors `threadDataById[threadId]` so the same map that backs the
 * right pane also keeps the column hydrated. Returns the thread's payload
 * (null while it loads).
 */
function useLiveThread(threadId: string) {
  const registerLiveThread = useThreadStore((s) => s.registerLiveThread);
  const unregisterLiveThread = useThreadStore((s) => s.unregisterLiveThread);

  useEffect(() => {
    registerLiveThread(threadId);
    return () => {
      unregisterLiveThread(threadId);
    };
  }, [threadId, registerLiveThread, unregisterLiveThread]);

  // Read directly from the unified payload map (the column's body runs OUTSIDE
  // its own <ThreadProvider>). The conversation reads the same thread via
  // context once it's mounted under the provider.
  return useThreadStore((s) => s.threadDataById[threadId] ?? null);
}

/** Whether the pointer is over the column, in a ref: the search shortcut reads it. */
function useColumnHover() {
  const isHoveredRef = useRef(false);
  const markHovered = useCallback(() => {
    isHoveredRef.current = true;
  }, []);
  const markNotHovered = useCallback(() => {
    isHoveredRef.current = false;
  }, []);
  return { isHoveredRef, markHovered, markNotHovered };
}

/**
 * The column's own search: its bar's state, the Ctrl+F shortcut that opens it
 * for the column under focus or pointer, and the handlers that track the pointer.
 */
function useColumnSearch(
  columnRef: RefObject<HTMLDivElement | null>,
  streamRef: RefObject<MessageStreamHandle | null>,
  threadId: string,
) {
  const { searchOpen, setSearchOpen, handleSearchNavigate, handleSearchClose, handleSearchClear } =
    useThreadSearchState(streamRef, threadId);
  const { isHoveredRef, markHovered, markNotHovered } = useColumnHover();
  useColumnSearchShortcut(columnRef, isHoveredRef, threadId, setSearchOpen);
  return {
    searchOpen,
    handleSearchNavigate,
    handleSearchClose,
    handleSearchClear,
    markHovered,
    markNotHovered,
  };
}

/** The cell of a thread whose payload holds no thread. */
function ColumnNotFound() {
  const { t } = useTranslation();
  return (
    <div className="text-muted-foreground flex min-h-0 flex-1 items-center justify-center text-xs">
      {t('thread.notFound', 'Thread not found')}
    </div>
  );
}

/**
 * The line under the header of the selected column: the right pane, the
 * terminal and the share dialog act on it. Drawn over the header's own bottom
 * border.
 */
function ColumnSelectedBar({ threadId }: { threadId: string }) {
  return (
    <div
      aria-hidden
      className="bg-muted-foreground pointer-events-none absolute inset-x-0 bottom-0 z-40 h-0.5"
      data-testid={`grid-column-selected-${threadId}`}
    />
  );
}

/**
 * The column's header. Each cell carries its own thread actions (preview,
 * share, ⋮). Only the selected cell mounts the share dialog: a pointer-down
 * selects the cell before its menu opens, so the dialog that opens is this cell's.
 */
function ColumnHeader({
  thread,
  isSelected,
  marked,
  cellIndex,
  onRemove,
}: {
  thread: ComponentProps<typeof ThreadStatusPin>['thread'] & { id: string };
  isSelected: boolean;
  /** Draw the selected column's line under the header. */
  marked: boolean;
  cellIndex: number;
  onRemove?: (cellIndex: number) => void;
}) {
  const removeThisColumn = useCallback(() => {
    onRemove?.(cellIndex);
  }, [cellIndex, onRemove]);
  return (
    <>
      <ProjectHeader
        hideTimeline
        shareDialog={isSelected}
        moreActionsReveal="col-hover-fade"
        leading={
          <>
            <GripVertical className="icon-xs text-muted-foreground shrink-0" />
            {/* `status-glyph-dots`: like a sidebar thread row, a dot theme (Minimal) shows dots here. */}
            <span className="status-glyph-dots inline-flex shrink-0">
              <ThreadStatusPin thread={thread} hoverGroup="row" showStatusTooltip />
            </span>
          </>
        }
        trailing={
          onRemove ? (
            <RemoveColumnButton threadId={thread.id} onClick={removeThisColumn} />
          ) : undefined
        }
      />
      {marked && <ColumnSelectedBar threadId={thread.id} />}
    </>
  );
}

/** The button in a column's header that takes the column out of the grid. */
function RemoveColumnButton({ threadId, onClick }: { threadId: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <TooltipIconButton
      tooltip={t('live.removeFromGrid', 'Remove from grid')}
      onClick={onClick}
      reveal="col-hover-fade"
      className="size-5 shrink-0"
      data-testid={`grid-remove-${threadId}`}
    >
      <X className="icon-xs" />
    </TooltipIconButton>
  );
}

/**
 * A single grid column. Owns the column chrome (header, drag handle, selection,
 * per-column search) and renders the shared `ThreadConversation` for the body,
 * so the messages / tool cards / session summary / follow-up input behave
 * exactly like the main thread view.
 */
export const ThreadColumn = memo(function ThreadColumn({
  threadId,
  cellIndex,
  alone = false,
  onRemove,
  onOpenLightbox,
}: Props) {
  const streamRef = useRef<MessageStreamHandle>(null);

  const columnRef = useRef<HTMLDivElement>(null);
  const dragHandleRef = useRef<HTMLDivElement>(null);

  const { isSelected, marked, selectThisColumn } = useColumnSelection(threadId, alone);

  const thread = useLiveThread(threadId);
  const loading = thread === null;

  const isDragging = useColumnDrag(columnRef, dragHandleRef, threadId, loading);

  const search = useColumnSearch(columnRef, streamRef, threadId);
  useColumnFocusRequest(columnRef, threadId, loading);

  if (loading) {
    return (
      <div className="flex min-h-0 flex-1">
        <LoadingState testId={`grid-column-loading-${threadId}`} />
      </div>
    );
  }

  if (!thread) return <ColumnNotFound />;

  return (
    <ThreadProvider threadId={threadId}>
      <div
        ref={columnRef}
        className={cn(
          'group/col relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
          isDragging && 'opacity-50',
        )}
        data-testid={`grid-column-${threadId}`}
        data-grid-cell
        data-selected={isSelected ? 'true' : undefined}
        data-grid-active={marked || undefined}
        onPointerDownCapture={selectThisColumn}
        onPointerEnter={search.markHovered}
        onPointerLeave={search.markNotHovered}
      >
        <div ref={dragHandleRef} className="relative shrink-0 cursor-grab active:cursor-grabbing">
          <ColumnHeader
            thread={thread}
            isSelected={isSelected}
            marked={marked}
            cellIndex={cellIndex}
            onRemove={onRemove}
          />
        </div>

        <div className="absolute top-9 right-2 z-30">
          <ThreadSearchBar
            threadId={threadId}
            open={search.searchOpen}
            onClose={search.handleSearchClose}
            onNavigateToMessage={search.handleSearchNavigate}
            onClearHighlights={search.handleSearchClear}
            testIdPrefix={`grid-search-${threadId}`}
            variant="column-overlay"
          />
        </div>

        {/* Columns sit side by side: a row skipped for being offscreen sideways
            blinked and moved the scroll when the column came back. */}
        <OffscreenRowSkippingContext.Provider value={false}>
          <ThreadConversation
            streamRef={streamRef}
            onOpenLightbox={onOpenLightbox}
            className="min-h-0 flex-1"
          />
        </OffscreenRowSkippingContext.Provider>
      </div>
    </ThreadProvider>
  );
});
