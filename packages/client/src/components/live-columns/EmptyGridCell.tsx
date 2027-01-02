import { Search, Sparkles, SquarePen, X } from 'lucide-react';
import { memo, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { editablePrompt, placeFocus } from '@/components/live-columns/place-focus';
import { SCRATCH_PICK } from '@/components/live-columns/scratch-pick';
import { CORNER_CLEARANCE, cornerClearance } from '@/components/pane-corners/corner-clearance';
import { NewThreadInput } from '@/components/thread/NewThreadInput';
import { ThreadSearchDialog } from '@/components/ThreadSearchDialog';
import { Button } from '@/components/ui/button';
import { opensOnScreenKeyboard } from '@/hooks/use-mobile';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { cn } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';

interface Props {
  cellIndex: number;
  onCreated: (threadId: string) => void;
  /** Load an existing thread into this cell. */
  onLoadExisting: (threadId: string) => void;
  initialProjectId?: string;
  onConsumePreset?: () => void;
  onRequestPickProject: () => void;
  /** Close this empty cell (its column goes when it has nothing else). Absent: not closable. */
  onClose?: () => void;
  /** The send placed its thread under the client-chosen id (openspec `optimistic-thread-create`). */
  onSeeded: (threadId: string) => void;
  /** The create failed: the project (null for scratch) and prompt to compose again with. */
  onCreateFailed: (threadId: string, prompt: string, projectId: string | null) => void;
  /** The prompt the composer starts with: a failed create's, or an issue's. */
  initialPrompt?: string;
  /** With `initialPrompt`: the composer starts in worktree mode. */
  initialWorktree?: boolean;
  /** The composer took `initialPrompt`, or was cancelled: forget it. */
  onDiscardPrompt?: () => void;
}

export const EmptyGridCell = memo(function EmptyGridCell({
  cellIndex,
  onCreated,
  onLoadExisting,
  initialProjectId,
  onConsumePreset,
  onRequestPickProject,
  onClose,
  onSeeded,
  onCreateFailed,
  initialPrompt,
  initialWorktree,
  onDiscardPrompt,
}: Props) {
  const { t } = useTranslation();
  const [threadPickerOpen, setThreadPickerOpen] = useState(false);
  const {
    selectedProject,
    scratchMode,
    setScratchMode,
    handleCancel,
    handleScratchFailed,
    handleProjectFailed,
  } = useCellCompose({ initialProjectId, onConsumePreset, onCreateFailed, onDiscardPrompt });

  const cellRef = useRef<HTMLDivElement>(null);
  useComposeFocus(cellRef, scratchMode ? SCRATCH_PICK : selectedProject);

  // The composer keeps the prompt it mounted with. Forgotten here at once: it is
  // kept by cell index, which another cell takes when a column closes or is added.
  useEffect(() => {
    if (initialPrompt !== undefined) onDiscardPrompt?.();
  }, [initialPrompt, onDiscardPrompt]);

  if (scratchMode) {
    return (
      <div
        ref={cellRef}
        className="bg-muted/10 relative flex h-full w-full min-w-0 flex-col overflow-hidden"
        data-testid={`grid-empty-cell-${cellIndex}`}
        onPointerDownCapture={() => focusComposeProject(null)}
      >
        <CloseCellButton cellIndex={cellIndex} onClose={onClose} />
        <NewThreadInput
          isScratchOverride
          onCreated={onCreated}
          onCancel={handleCancel}
          onSeeded={onSeeded}
          onCreateFailed={handleScratchFailed}
          initialPrompt={initialPrompt}
        />
      </div>
    );
  }

  if (!selectedProject) {
    return (
      <div
        className="bg-muted/10 hover:bg-muted/30 relative flex h-full w-full flex-wrap items-center justify-center gap-2 p-4 transition-colors"
        data-testid={`grid-empty-cell-${cellIndex}`}
      >
        <CloseCellButton cellIndex={cellIndex} onClose={onClose} />
        <Button
          variant="default"
          size="sm"
          data-testid={`grid-empty-new-${cellIndex}`}
          onClick={onRequestPickProject}
        >
          <SquarePen className="icon-sm" />
          {t('live.newThread', 'New thread')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          data-testid={`grid-empty-new-scratch-${cellIndex}`}
          onClick={() => setScratchMode(true)}
        >
          <Sparkles className="icon-sm" />
          {t('live.newScratch', 'New scratch')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          data-testid={`grid-empty-search-${cellIndex}`}
          onClick={() => setThreadPickerOpen(true)}
        >
          <Search className="icon-sm" />
          {t('live.searchThreadButton', 'Search thread')}
        </Button>
        {/* The same popup as Ctrl+Shift+L; the chosen thread loads into this cell. */}
        <ThreadSearchDialog
          open={threadPickerOpen}
          onOpenChange={setThreadPickerOpen}
          onSelect={onLoadExisting}
        />
      </div>
    );
  }

  return (
    <div
      ref={cellRef}
      className="bg-muted/10 relative flex h-full w-full min-w-0 flex-col overflow-hidden"
      data-testid={`grid-empty-cell-${cellIndex}`}
      onPointerDownCapture={() => focusComposeProject(selectedProject)}
    >
      <CloseCellButton cellIndex={cellIndex} onClose={onClose} />
      <NewThreadInput
        projectIdOverride={selectedProject}
        onCreated={onCreated}
        onCancel={handleCancel}
        onSeeded={onSeeded}
        onCreateFailed={handleProjectFailed}
        initialPrompt={initialPrompt}
        initialWorktree={initialWorktree}
      />
    </div>
  );
});

/**
 * Puts the cursor in the cell's prompt when it starts to compose (`composing`:
 * what it composes on). The prompt asks once as it mounts, but a new column past
 * the edge of the grid may refuse the focus until the grid has scrolled to it,
 * and what the user typed meanwhile went to another thread's prompt.
 */
function useComposeFocus(cellRef: RefObject<HTMLDivElement | null>, composing: string | null) {
  useEffect(() => {
    if (!composing || opensOnScreenKeyboard()) return;
    return placeFocus(() => (cellRef.current ? editablePrompt(cellRef.current) : null));
  }, [cellRef, composing]);
}

/**
 * What the cell composes: a project, the scratch pads, or nothing yet; the
 * preset it adopts; and what a cancel or a failed create does to it.
 */
function useCellCompose({
  initialProjectId,
  onConsumePreset,
  onCreateFailed,
  onDiscardPrompt,
}: Pick<Props, 'initialProjectId' | 'onConsumePreset' | 'onCreateFailed' | 'onDiscardPrompt'>) {
  const [selectedProject, setSelectedProject] = useState<string | null>(initialProjectId ?? null);
  const [scratchMode, setScratchMode] = useState(false);
  // A quick chat composed here takes the focus as a project's composer does.
  useEffect(() => {
    if (scratchMode) focusComposeProject(null);
  }, [scratchMode]);

  // Sync from preset coming in via props (header "+" or Ctrl+N landed a project
  // in this cell). Mount-time presets and post-mount presets are handled the
  // same way: adopt the project, then tell the parent to clear the entry so
  // the cell isn't repeatedly resurrected.
  const adoptPreset = useStableCallback((presetProjectId: string | null | undefined) => {
    // The scratch pads were picked: compose a scratch thread.
    if (presetProjectId === SCRATCH_PICK) {
      setSelectedProject(null);
      setScratchMode(true);
      onConsumePreset?.();
      return;
    }
    if (!presetProjectId) return;
    // A preset present at mount is already the cell's project: focus it all the same.
    focusComposeProject(presetProjectId);
    if (presetProjectId !== selectedProject) {
      setSelectedProject(presetProjectId);
      setScratchMode(false);
      onConsumePreset?.();
    }
  });
  useEffect(() => {
    adoptPreset(initialProjectId);
  }, [initialProjectId, adoptPreset]);

  const handleCancel = useCallback(() => {
    setSelectedProject(null);
    setScratchMode(false);
    onDiscardPrompt?.();
  }, [onDiscardPrompt]);
  const handleScratchFailed = useCallback(
    (threadId: string, prompt: string) => onCreateFailed(threadId, prompt, null),
    [onCreateFailed],
  );
  const handleProjectFailed = useCallback(
    (threadId: string, prompt: string) => onCreateFailed(threadId, prompt, selectedProject),
    [onCreateFailed, selectedProject],
  );
  return {
    selectedProject,
    scratchMode,
    setScratchMode,
    handleCancel,
    handleScratchFailed,
    handleProjectFailed,
  };
}

/**
 * A cell composing a thread (on a project, or a quick chat: `null`) is the
 * grid's focus: the right pane, the terminal and the thread list follow that
 * project, not the column that was selected before (whose thread is not the
 * one being written).
 */
function focusComposeProject(projectId: string | null) {
  const ui = useUIStore.getState();
  if (ui.gridSelectedThreadId) ui.setGridSelectedThreadId(null);
  const projects = useProjectStore.getState();
  // A quick chat (`null`) has no project: nothing of another one stays shown.
  if (projects.selectedProjectId !== projectId) projects.selectProject(projectId);
}

/** The X at the top right of an empty cell; rendered only when the cell can close. */
function CloseCellButton({ cellIndex, onClose }: { cellIndex: number; onClose?: () => void }) {
  const { t } = useTranslation();
  if (!onClose) return null;
  return (
    // As tall as the other columns' headers: the strip a pane toggle may lie over.
    <div
      ref={cornerClearance}
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 z-10 flex h-10 items-center justify-end pr-1.5',
        CORNER_CLEARANCE,
      )}
    >
      <Button
        variant="muted"
        size="icon-xs"
        className="pointer-events-auto"
        aria-label={t('live.closeCell', 'Close')}
        title={t('live.closeCell', 'Close')}
        data-testid={`grid-empty-close-${cellIndex}`}
        onClick={onClose}
      >
        <X className="icon-sm" />
      </Button>
    </div>
  );
}
