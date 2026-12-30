import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
import { monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import type { Thread, ThreadStage } from '@funny/shared';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import {
  type Ref,
  useState,
  useEffect,
  useImperativeHandle,
  useRef,
  useMemo,
  useCallback,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { KanbanColumn } from '@/components/kanban/KanbanColumn';
import type { KanbanColumnPages } from '@/components/kanban/use-column-pages';
import { useRevealPickedProject } from '@/components/live-columns/use-reveal-picked-project';
import { SlideUpPrompt } from '@/components/SlideUpPrompt';
import { toast } from '@/components/ui/toast';
import { readThreadGitStatus } from '@/data/git/read';
import { useProjects } from '@/data/projects/hooks';
import { useProjectThreadMode } from '@/data/runner/hooks';
import { groupThreadsByStage } from '@/data/threads/views';
import { useThreadCreation } from '@/hooks/use-thread-creation';
import { isThreadPage } from '@/lib/thread-focus';
import { stageConfig } from '@/lib/thread-utils';
import { buildPath } from '@/lib/url';
import { resolveThreadBranch } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useThreadStore } from '@/stores/thread-store';

interface KanbanViewProps {
  threads: Thread[];
  projectId?: string;
  search?: string;
  caseSensitive?: boolean;
  contentSnippets?: Map<string, string>;
  highlightThreadId?: string;
  /** Loads more of a column from the server as it scrolls; without it only `threads` show. */
  pages?: KanbanColumnPages;
  /** Lets the view's header start a thread on the board (in its backlog). */
  ref?: Ref<KanbanViewHandle>;
}

export interface KanbanViewHandle {
  /** Opens the new-thread prompt for `projectId`, in the backlog column. */
  addThread: (projectId: string) => void;
}

const STAGES: ThreadStage[] = ['backlog', 'planning', 'in_progress', 'review', 'done', 'archived'];

type Translate = ReturnType<typeof useTranslation>['t'];

interface DeleteConfirmState {
  threadId: string;
  projectId: string;
  title: string;
  isWorktree?: boolean;
}

interface MergeWarningState {
  threadId: string;
  title: string;
  sourceStage: ThreadStage;
  newStage: ThreadStage;
  gitState: string;
}

export function KanbanView({
  threads,
  projectId,
  search,
  caseSensitive,
  contentSnippets,
  highlightThreadId: initialHighlightId,
  pages,
  ref,
}: KanbanViewProps) {
  const { t } = useTranslation();
  const archiveThread = useThreadStore((s) => s.archiveThread);
  const projects = useProjects();

  const highlightThreadId = useFadingHighlight(initialHighlightId);
  const slideUp = useSlideUpThread(ref, t);
  const deletion = useThreadDeletion(t);
  const merge = useMergeWarning({ projectId, threads, t });
  const boardRef = useKanbanDragAndDrop({
    projectId,
    threads,
    t,
    onMergeWarning: merge.setMergeWarning,
  });

  const handleArchiveRequest = useCallback(
    (thread: Thread) => {
      archiveThread(thread.id, thread.projectId);
      toast.success(t('toast.threadArchived', { title: threadDisplayTitle(thread.title) }));
    },
    [archiveThread, t],
  );

  const projectInfoById = useMemo(() => {
    const map: Record<string, { name: string; color?: string; path?: string }> = {};
    for (const p of projects) map[p.id] = { name: p.name, color: p.color, path: p.path };
    return map;
  }, [projects]);

  const threadsByStage = useMemo(() => groupThreadsByStage(threads), [threads]);

  return (
    <>
      <div ref={boardRef} className="flex h-full gap-3 overflow-x-auto px-4 py-2">
        {STAGES.map((stage) => (
          <KanbanColumn
            key={stage}
            stage={stage}
            threads={threadsByStage[stage]}
            projectInfoById={projectInfoById}
            onDelete={deletion.handleDeleteRequest}
            onArchive={handleArchiveRequest}
            projectId={projectId}
            projects={projects}
            onAddThread={slideUp.handleAddThread}
            search={search}
            caseSensitive={caseSensitive}
            contentSnippets={contentSnippets}
            highlightThreadId={highlightThreadId}
            hasMoreOnServer={pages?.withMore.has(stage)}
            loadingMore={pages?.loading.has(stage)}
            onLoadMore={pages?.loadMore}
          />
        ))}
      </div>

      <DeleteThreadDialog
        deleteConfirm={deletion.deleteConfirm}
        loading={deletion.deleteLoading}
        onClose={deletion.closeDeleteConfirm}
        onConfirm={deletion.handleDeleteConfirm}
      />

      <MergeWarningDialog
        mergeWarning={merge.mergeWarning}
        onClose={merge.closeMergeWarning}
        onConfirm={merge.handleMergeWarningConfirm}
      />

      <SlideUpPrompt
        open={slideUp.open}
        onClose={slideUp.close}
        onSubmit={slideUp.handlePromptSubmit}
        loading={slideUp.creating}
        projectId={slideUp.projectId}
      />
    </>
  );
}

/** Highlights the card the user came from, then fades it out. */
function useFadingHighlight(initialId: string | undefined) {
  const [highlightThreadId, setHighlightThreadId] = useState<string | undefined>(initialId);
  useEffect(() => {
    if (!highlightThreadId) return;
    const timer = setTimeout(() => setHighlightThreadId(undefined), 3000);
    return () => clearTimeout(timer);
  }, [highlightThreadId]);
  return highlightThreadId;
}

/** The new-thread prompt that slides up over the board, in a column's stage. */
function useSlideUpThread(ref: Ref<KanbanViewHandle> | undefined, t: Translate) {
  const loadThreadsForProject = useThreadStore((s) => s.loadThreadsForProject);
  const [open, setOpen] = useState(false);
  const [projectId, setProjectId] = useState<string | undefined>(undefined);
  const [stage, setStage] = useState<ThreadStage>('backlog');

  const handleAddThread = useCallback((threadProjectId: string, threadStage: ThreadStage) => {
    setProjectId(threadProjectId);
    setStage(threadStage);
    setOpen(true);
  }, []);
  useImperativeHandle(
    ref,
    () => ({ addThread: (threadProjectId) => handleAddThread(threadProjectId, 'backlog') }),
    [handleAddThread],
  );

  // Kanban forces idle for backlog/planning columns; in_progress runs normally.
  // Local/worktree comes from the caller's runtime row (project-runtime-settings).
  const defaultThreadMode = useProjectThreadMode(projectId);
  const revealPickedProject = useRevealPickedProject();
  const { creating, createThread } = useThreadCreation({
    projectId: projectId ?? null,
    defaultThreadMode,
    forceIdle: stage === 'backlog' || stage === 'planning',
    stage: stage === 'planning' ? 'planning' : undefined,
    onSuccess: async (_threadId, _kind, thread) => {
      if (projectId) await loadThreadsForProject(projectId);
      toast.success(t('toast.threadCreated', { title: threadDisplayTitle(thread?.title) }));
    },
  });

  // The column's button offers every project: one the filter leaves out is added
  // to it, or the new card would not show. At the send, not when the server
  // answers: by then the user may have left the board, and this would bring it back.
  const handlePromptSubmit: typeof createThread = (...args) => {
    if (projectId) revealPickedProject(projectId);
    return createThread(...args);
  };

  const close = useCallback(() => setOpen(false), []);
  return { open, close, projectId, handleAddThread, handlePromptSubmit, creating };
}

/** Asks before deleting a thread, and leaves its page when it was open. */
function useThreadDeletion(t: Translate) {
  const navigate = useNavigate();
  const deleteThread = useThreadStore((s) => s.deleteThread);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const handleDeleteRequest = useCallback((thread: Thread) => {
    setDeleteConfirm({
      threadId: thread.id,
      projectId: thread.projectId,
      title: threadDisplayTitle(thread.title),
      isWorktree: thread.mode === 'worktree' && !!resolveThreadBranch(thread),
    });
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    if (!deleteConfirm) return;
    return whilePending(setDeleteLoading, async () => {
      const { threadId, projectId: threadProjectId, title } = deleteConfirm;
      const wasOpenPage = isThreadPage(threadId);
      const deleted = await deleteThread(threadId, threadProjectId);
      setDeleteConfirm(null);
      // A refused delete already brought the card back with an error toast.
      if (!deleted) return;
      toast.success(t('toast.threadDeleted', { title }));
      if (wasOpenPage) navigate(buildPath(`/projects/${threadProjectId}`));
    });
  }, [deleteConfirm, deleteThread, navigate, t]);

  const closeDeleteConfirm = useCallback(() => setDeleteConfirm(null), []);
  return {
    deleteConfirm,
    deleteLoading,
    handleDeleteRequest,
    handleDeleteConfirm,
    closeDeleteConfirm,
  };
}

/** A move to Done that would leave uncommitted changes behind, waiting for confirmation. */
function useMergeWarning({
  projectId,
  threads,
  t,
}: {
  projectId?: string;
  threads: Thread[];
  t: Translate;
}) {
  const updateThreadStage = useThreadStore((s) => s.updateThreadStage);
  const [mergeWarning, setMergeWarning] = useState<MergeWarningState | null>(null);

  const handleMergeWarningConfirm = useCallback(() => {
    if (!mergeWarning) return;
    const { threadId, title, sourceStage, newStage } = mergeWarning;
    const targetProjectId = projectId || threads.find((th) => th.id === threadId)?.projectId;
    if (targetProjectId) {
      updateThreadStage(threadId, targetProjectId, newStage);
      toastThreadMoved(t, title, sourceStage, newStage);
    }
    setMergeWarning(null);
  }, [mergeWarning, projectId, threads, updateThreadStage, t]);

  const closeMergeWarning = useCallback(() => setMergeWarning(null), []);
  return { mergeWarning, setMergeWarning, handleMergeWarningConfirm, closeMergeWarning };
}

function toastThreadMoved(t: Translate, title: string, from: ThreadStage, to: ThreadStage) {
  const fromLabel = t(stageConfig[from].labelKey);
  const toLabel = t(stageConfig[to].labelKey);
  toast.success(t('toast.threadMoved', { title, from: fromLabel, to: toLabel }));
}

interface KanbanCardDrop {
  threadId: string;
  threadProjectId: string;
  sourceStage: ThreadStage;
  newStage: ThreadStage;
}

/** A card dropped on another column, or null for any other drop. */
function readCardDrop({ source, location }: { source: any; location: any }): KanbanCardDrop | null {
  const targets = location.current.dropTargets;
  if (!targets.length) return null;
  if (source.data.type !== 'kanban-card') return null;
  // The column target data is KanbanColumn's getData payload.
  const columnTarget = targets.find((target: any) => target.data.type === 'kanban-column');
  if (!columnTarget) return null;
  const newStage: ThreadStage = columnTarget.data.stage;
  // The drag data is KanbanCard's getInitialData payload.
  const sourceStage: ThreadStage = source.data.sourceStage;
  if (newStage === sourceStage) return null;
  return {
    threadId: source.data.threadId,
    threadProjectId: source.data.projectId,
    sourceStage,
    newStage,
  };
}

/**
 * Moving to Done with uncommitted changes asks first. Only dirty (uncommitted)
 * changes warn: unpushed commits are safe.
 */
function dirtyDoneWarning(drop: KanbanCardDrop, threads: Thread[]): MergeWarningState | null {
  if (drop.newStage !== 'done') return null;
  const thread = threads.find((th) => th.id === drop.threadId);
  // The dragged card is on screen, so its column asked for its status.
  const gitStatus = readThreadGitStatus(drop.threadId);
  if (!thread?.branch || gitStatus?.state !== 'dirty') return null;
  return {
    threadId: drop.threadId,
    title: threadDisplayTitle(thread.title),
    sourceStage: drop.sourceStage,
    newStage: drop.newStage,
    gitState: gitStatus.state,
  };
}

/** Moves a dropped card to its column, and lets the board scroll while dragging. */
function useKanbanDragAndDrop({
  projectId,
  threads,
  t,
  onMergeWarning,
}: {
  projectId?: string;
  threads: Thread[];
  t: Translate;
  onMergeWarning: (warning: MergeWarningState) => void;
}) {
  const updateThreadStage = useThreadStore((s) => s.updateThreadStage);
  const archiveThread = useThreadStore((s) => s.archiveThread);
  const unarchiveThread = useThreadStore((s) => s.unarchiveThread);

  const handleDrop = useCallback(
    (args: { source: any; location: any }) => {
      const drop = readCardDrop(args);
      if (!drop) return;
      const warning = dirtyDoneWarning(drop, threads);
      if (warning) {
        onMergeWarning(warning);
        return;
      }
      moveThreadToStage(
        drop.threadId,
        projectId || drop.threadProjectId,
        drop.sourceStage,
        drop.newStage,
        { archiveThread, unarchiveThread, updateThreadStage },
      );
      const title = threads.find((th) => th.id === drop.threadId)?.title || drop.threadId;
      toastThreadMoved(t, title, drop.sourceStage, drop.newStage);
    },
    [projectId, updateThreadStage, archiveThread, unarchiveThread, threads, t, onMergeWarning],
  );

  useEffect(() => {
    return monitorForElements({ onDrop: handleDrop });
  }, [handleDrop]);

  const boardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    return autoScrollForElements({ element: el });
  }, []);
  return boardRef;
}

function DeleteThreadDialog({
  deleteConfirm,
  loading,
  onClose,
  onConfirm,
}: {
  deleteConfirm: DeleteConfirmState | null;
  loading: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={!!deleteConfirm}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('dialog.deleteThread')}
      description={t('dialog.deleteThreadDesc', {
        title: shortenWarningTitle(deleteConfirm?.title),
      })}
      warning={deleteConfirm?.isWorktree ? t('dialog.worktreeWarning') : undefined}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('common.delete')}
      loading={loading}
      onCancel={() => onClose()}
      onConfirm={onConfirm}
    />
  );
}

function moveThreadToStage(
  threadId: string,
  projectId: string,
  source: ThreadStage,
  target: ThreadStage,
  actions: Pick<
    ReturnType<typeof useThreadStore.getState>,
    'archiveThread' | 'unarchiveThread' | 'updateThreadStage'
  >,
) {
  if (target === 'archived') actions.archiveThread(threadId, projectId);
  else if (source === 'archived') actions.unarchiveThread(threadId, projectId, target);
  else actions.updateThreadStage(threadId, projectId, target);
}

function MergeWarningDialog({
  mergeWarning,
  onClose,
  onConfirm,
}: {
  mergeWarning: { gitState: string; title: string } | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={!!mergeWarning}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(`dialog.${mergeWarningKey(mergeWarning?.gitState)}`)}
      description={t(`dialog.${mergeWarningKey(mergeWarning?.gitState)}Desc`, {
        title: shortenWarningTitle(mergeWarning?.title),
      })}
      variant="default"
      cancelLabel={t('common.cancel')}
      confirmLabel={t('common.continue')}
      onCancel={() => onClose()}
      onConfirm={onConfirm}
    />
  );
}

function mergeWarningKey(state: string | undefined) {
  if (state === 'unpushed') return 'unpushedChanges';
  if (state === 'dirty') return 'dirtyChanges';
  return 'unmergedChanges';
}
function shortenWarningTitle(title: string | undefined) {
  return title && title.length > 80 ? title.slice(0, 80) + '…' : title;
}
