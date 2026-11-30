import { draggable } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { X, GripVertical } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { type MessageStreamHandle } from '@/components/thread/MessageStream';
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

/** How long the column's flash lasts (`grid-column-flash` in globals.css). */
const GRID_COLUMN_FLASH_MS = 1200;

type OpenLightboxFn = (images: { src: string; alt: string }[], index: number) => void;

interface Props {
  threadId: string;
  cellIndex: number;
  onRemove?: (cellIndex: number) => void;
  onOpenLightbox?: OpenLightboxFn;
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
  onRemove,
  onOpenLightbox,
}: Props) {
  const { t } = useTranslation();
  const streamRef = useRef<MessageStreamHandle>(null);

  const columnRef = useRef<HTMLDivElement>(null);
  const dragHandleRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Grid selection: the global right pane (and the share dialog) act on the
  // selected thread. Any pointer-down inside this column
  // selects it (capture phase, so inner handlers can't swallow it).
  const isSelected = useUIStore((s) => s.gridSelectedThreadId === threadId);
  const setGridSelectedThreadId = useUIStore((s) => s.setGridSelectedThreadId);
  const selectThisColumn = useCallback(() => {
    setGridSelectedThreadId(threadId);
  }, [setGridSelectedThreadId, threadId]);
  const removeThisColumn = useCallback(() => {
    onRemove?.(cellIndex);
  }, [cellIndex, onRemove]);

  // Register for WS updates; fetch + unregister on unmount. The register
  // call anchors `threadDataById[threadId]` so the same map that backs the
  // right pane also keeps this column hydrated.
  const registerLiveThread = useThreadStore((s) => s.registerLiveThread);
  const unregisterLiveThread = useThreadStore((s) => s.unregisterLiveThread);

  useEffect(() => {
    registerLiveThread(threadId);
    return () => {
      unregisterLiveThread(threadId);
    };
  }, [threadId, registerLiveThread, unregisterLiveThread]);

  // Read directly from the unified payload map (this component body runs OUTSIDE
  // its own <ThreadProvider>). The conversation below reads the same thread via
  // context once it's mounted under the provider.
  const thread = useThreadStore((s) => s.threadDataById[threadId] ?? null);
  const loading = thread === null;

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
  }, [threadId, loading]);

  // Per-column search: Ctrl+F opens search for the column under focus or
  // pointer hover. Mirrors ThreadChatView but scoped so only one column
  // claims the shortcut. stopImmediatePropagation prevents siblings from
  // also opening, and the browser's default find is preempted.
  const { searchOpen, setSearchOpen, handleSearchNavigate, handleSearchClose, handleSearchClear } =
    useThreadSearchState(streamRef, threadId);
  const isHoveredRef = useRef(false);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!isThreadSearchShortcut(e)) return;
      const root = columnRef.current;
      if (!root) return;
      const focusInside = document.activeElement ? root.contains(document.activeElement) : false;
      if (!focusInside && !isHoveredRef.current) return;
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
  }, [threadId, setSearchOpen]);

  // Opened from the thread list: put the cursor in this column's prompt and
  // flash its border. The prompt mounts with the conversation, a few frames
  // after the payload loads, so look for it for a short while. The request is
  // cleared when the flash is over (nonce-guarded, so a newer one survives).
  const focusRequest = useGridColumnFocus((s) =>
    s.request?.threadId === threadId ? s.request : null,
  );
  const flashNonce = focusRequest && !loading ? focusRequest.nonce : null;
  useEffect(() => {
    if (flashNonce === null) return;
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
      () => useGridColumnFocus.getState().consume(flashNonce),
      GRID_COLUMN_FLASH_MS,
    );
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [flashNonce, threadId]);

  if (loading) {
    return (
      <div className="border-border flex min-h-0 flex-1 rounded-sm border">
        <LoadingState testId={`grid-column-loading-${threadId}`} />
      </div>
    );
  }

  if (!thread) {
    return (
      <div className="border-border text-muted-foreground flex min-h-0 flex-1 items-center justify-center rounded-sm border text-xs">
        {t('thread.notFound', 'Thread not found')}
      </div>
    );
  }

  return (
    <ThreadProvider threadId={threadId}>
      <div
        ref={columnRef}
        className={cn(
          'group/col relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-sm border border-border',
          isDragging && 'opacity-50',
          isSelected && 'border-primary/25',
        )}
        data-testid={`grid-column-${threadId}`}
        data-grid-cell
        data-selected={isSelected ? 'true' : undefined}
        onPointerDownCapture={selectThisColumn}
        onPointerEnter={() => {
          isHoveredRef.current = true;
        }}
        onPointerLeave={() => {
          isHoveredRef.current = false;
        }}
      >
        {flashNonce !== null && (
          <div
            key={flashNonce}
            aria-hidden
            className="grid-column-flash pointer-events-none absolute inset-0 z-40 rounded-sm"
            data-testid={`grid-column-flash-${threadId}`}
          />
        )}

        <div ref={dragHandleRef} className="shrink-0 cursor-grab active:cursor-grabbing">
          {/* Each cell carries its own thread actions (preview, share, ⋮). Only the
              selected cell mounts the share dialog: a pointer-down selects the cell
              before its menu opens, so the dialog that opens is this cell's. */}
          <ProjectHeader
            hideTimeline
            shareDialog={isSelected}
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
                <TooltipIconButton
                  tooltip={t('live.removeFromGrid', 'Remove from grid')}
                  onClick={removeThisColumn}
                  reveal="col-hover-fade"
                  className="size-5 shrink-0"
                  data-testid={`grid-remove-${threadId}`}
                >
                  <X className="icon-xs" />
                </TooltipIconButton>
              ) : undefined
            }
          />
        </div>

        <div className="absolute top-9 right-2 z-30">
          <ThreadSearchBar
            threadId={threadId}
            open={searchOpen}
            onClose={handleSearchClose}
            onNavigateToMessage={handleSearchNavigate}
            onClearHighlights={handleSearchClear}
            testIdPrefix={`grid-search-${threadId}`}
            variant="column-overlay"
          />
        </div>

        <ThreadConversation
          streamRef={streamRef}
          onOpenLightbox={onOpenLightbox}
          className="min-h-0 flex-1"
        />
      </div>
    </ThreadProvider>
  );
});
