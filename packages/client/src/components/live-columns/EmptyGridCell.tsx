import {
  FolderIcon,
  GripVertical,
  ListTree,
  NotebookPen,
  Search,
  Sparkles,
  SquarePen,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { loadThreadForColumn } from '@/components/live-columns/load-thread-for-column';
import { SCRATCH_PICK } from '@/components/live-columns/scratch-pick';
import { ThreadPickerDialog } from '@/components/live-columns/ThreadPickerDialog';
import { NewThreadInput } from '@/components/thread/NewThreadInput';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { useProjectById } from '@/data/projects/hooks';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { cn } from '@/lib/utils';

interface Props {
  cellIndex: number;
  onCreated: (threadId: string) => void;
  /** Load an existing thread into this cell. */
  onLoadExisting: (threadId: string) => void;
  initialProjectId?: string;
  onConsumePreset?: () => void;
  onRequestPickProject: () => void;
  /** Thread ids already placed in the grid (for the "in grid" hint). */
  gridThreadIds?: Set<string>;
  /** Close this empty cell (its column goes when it has nothing else). Absent: not closable. */
  onClose?: () => void;
}

export const EmptyGridCell = memo(function EmptyGridCell({
  cellIndex,
  onCreated,
  onLoadExisting,
  initialProjectId,
  onConsumePreset,
  onRequestPickProject,
  gridThreadIds,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const [selectedProject, setSelectedProject] = useState<string | null>(initialProjectId ?? null);
  const [scratchMode, setScratchMode] = useState(false);
  const [threadPickerOpen, setThreadPickerOpen] = useState(false);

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
    if (presetProjectId && presetProjectId !== selectedProject) {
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
  }, []);

  // The column shows the thread's payload at once: load it before handing over.
  const handleCreated = useCallback(
    async (threadId: string) => {
      await loadThreadForColumn(threadId);
      onCreated(threadId);
    },
    [onCreated],
  );

  if (scratchMode) {
    return (
      <ComposeCell cellIndex={cellIndex} projectId={null} onClose={onClose}>
        {(onCreatingChange) => (
          <NewThreadInput
            isScratchOverride
            onCreated={handleCreated}
            onCancel={handleCancel}
            onCreatingChange={onCreatingChange}
          />
        )}
      </ComposeCell>
    );
  }

  if (!selectedProject) {
    return (
      <div
        className="border-border/60 bg-muted/10 hover:border-primary/50 hover:bg-muted/30 relative flex h-full w-full flex-wrap items-center justify-center gap-2 rounded-sm border-2 border-dashed p-4 transition-colors"
        data-testid={`grid-empty-cell-${cellIndex}`}
      >
        <CloseCellButton cellIndex={cellIndex} onClose={onClose} />
        <Button
          variant="default"
          size="sm"
          className="h-7"
          data-testid={`grid-empty-new-${cellIndex}`}
          onClick={onRequestPickProject}
        >
          <SquarePen className="icon-sm" />
          {t('live.newThread', 'New thread')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7"
          data-testid={`grid-empty-new-scratch-${cellIndex}`}
          onClick={() => setScratchMode(true)}
        >
          <Sparkles className="icon-sm" />
          {t('live.newScratch', 'New scratch')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7"
          data-testid={`grid-empty-search-${cellIndex}`}
          onClick={() => setThreadPickerOpen(true)}
        >
          <Search className="icon-sm" />
          {t('live.searchThreadButton', 'Search thread')}
        </Button>
        <ThreadPickerDialog
          open={threadPickerOpen}
          onOpenChange={setThreadPickerOpen}
          gridThreadIds={gridThreadIds}
          onSelect={onLoadExisting}
        />
      </div>
    );
  }

  return (
    <ComposeCell
      cellIndex={cellIndex}
      projectId={selectedProject}
      onClose={onClose}
      footer={
        <>
          <div className="border-border/40 flex shrink-0 items-center justify-center border-t px-3 py-1.5">
            <Button
              variant="muted"
              size="sm"
              className="h-7"
              data-testid={`grid-load-existing-${cellIndex}`}
              onClick={() => setThreadPickerOpen(true)}
            >
              <ListTree className="icon-sm" />
              {t('live.loadExisting', 'Load existing thread')}
            </Button>
          </div>
          <ThreadPickerDialog
            open={threadPickerOpen}
            onOpenChange={setThreadPickerOpen}
            projectId={selectedProject}
            gridThreadIds={gridThreadIds}
            onSelect={onLoadExisting}
          />
        </>
      }
    >
      {(onCreatingChange) => (
        <NewThreadInput
          projectIdOverride={selectedProject}
          onCreated={handleCreated}
          onCancel={handleCancel}
          onCreatingChange={onCreatingChange}
        />
      )}
    </ComposeCell>
  );
});

/**
 * A cell composing a new thread. While the thread is created it is dressed
 * like the column that replaces it (solid border, a header with the project
 * and the prompt, no cell footer or close button), so the swap to the
 * conversation does not move the layout.
 */
function ComposeCell({
  cellIndex,
  projectId,
  onClose,
  footer,
  children,
}: {
  cellIndex: number;
  /** `null`: a scratch thread. */
  projectId: string | null;
  onClose?: () => void;
  footer?: ReactNode;
  children: (onCreatingChange: (prompt: string | null) => void) => ReactNode;
}) {
  const [creatingPrompt, setCreatingPrompt] = useState<string | null>(null);
  const creating = creatingPrompt !== null;
  return (
    <div
      className={cn(
        'relative flex h-full w-full min-w-0 flex-col overflow-hidden rounded-sm',
        creating ? 'border-border border' : 'border-border/60 bg-muted/10 border-2 border-dashed',
      )}
      data-testid={`grid-empty-cell-${cellIndex}`}
      data-creating={creating ? 'true' : undefined}
    >
      {creating ? (
        <CreatingCellHeader cellIndex={cellIndex} projectId={projectId} prompt={creatingPrompt} />
      ) : (
        <CloseCellButton cellIndex={cellIndex} onClose={onClose} />
      )}
      {children(setCreatingPrompt)}
      {!creating && footer}
    </div>
  );
}

/**
 * Stands in for the column's header while the thread is created: the same box
 * as `ProjectHeader` with the column's leading (grip, status slot) and the
 * breadcrumb, so nothing moves when the real header takes its place.
 */
function CreatingCellHeader({
  cellIndex,
  projectId,
  prompt,
}: {
  cellIndex: number;
  projectId: string | null;
  prompt: string;
}) {
  const { t } = useTranslation();
  const projectName = useProjectById(projectId)?.name;
  const title = prompt.split('\n', 1)[0]?.trim();
  return (
    <div
      className="border-border flex h-12 shrink-0 items-center border-b px-4 py-2"
      data-testid={`grid-creating-header-${cellIndex}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <GripVertical className="icon-xs text-muted-foreground shrink-0" />
        <span aria-hidden className="inline-flex size-3.5 shrink-0" />
        <Breadcrumb className="min-w-0">
          <BreadcrumbList>
            <BreadcrumbItem className="max-w-[120px] sm:max-w-[180px]">
              {projectId ? (
                <FolderIcon aria-hidden className="icon-sm text-muted-foreground shrink-0" />
              ) : (
                <NotebookPen aria-hidden className="icon-sm text-muted-foreground shrink-0" />
              )}
              <span className="truncate">
                {projectId ? projectName : t('scratch.label', 'Scratch')}
              </span>
            </BreadcrumbItem>
            {title && (
              <>
                <BreadcrumbSeparator className="shrink-0">/</BreadcrumbSeparator>
                <BreadcrumbItem className="max-w-[240px] min-w-0 sm:max-w-[360px] md:max-w-[520px]">
                  <span className="text-foreground truncate text-sm font-medium">{title}</span>
                </BreadcrumbItem>
              </>
            )}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
    </div>
  );
}

/** The X at the top right of an empty cell; rendered only when the cell can close. */
function CloseCellButton({ cellIndex, onClose }: { cellIndex: number; onClose?: () => void }) {
  const { t } = useTranslation();
  if (!onClose) return null;
  return (
    <Button
      variant="muted"
      size="icon-xs"
      className="absolute top-1.5 right-1.5 z-10"
      aria-label={t('live.closeCell', 'Close')}
      title={t('live.closeCell', 'Close')}
      data-testid={`grid-empty-close-${cellIndex}`}
      onClick={onClose}
    >
      <X className="icon-sm" />
    </Button>
  );
}
