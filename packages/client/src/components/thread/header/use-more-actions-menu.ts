import { threadDisplayTitle } from '@funny/shared/thread-title';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { toast } from '@/components/ui/toast';
import { toggleTool, useWorkbenchToolActive } from '@/components/workbench/workbench-controller';
import { useProjectById, useProjectCurrentBranch } from '@/data/projects/hooks';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { useTooltipMenu } from '@/hooks/use-tooltip-menu';
import { api } from '@/lib/api';
import { scopedViewPath } from '@/lib/project-scope';
import { isGridShown } from '@/lib/thread-focus';
import { stageConfig } from '@/lib/thread-utils';
import * as variant from '@/lib/thread-variant';
import { toastError } from '@/lib/toast-error';
import { buildPath } from '@/lib/url';
import { resolveThreadBranch } from '@/lib/utils';
import { type Editor } from '@/stores/settings-store';
import {
  getThreadById,
  useThreadId,
  useThreadProjectId,
  useThreadSelector,
  useThreadStatus,
  useThreadWorktreePath,
} from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { selectPanelOpen, useUIStore } from '@/stores/ui-store';

import { threadToMarkdown } from './thread-to-markdown';

/**
 * Owns the state, store reads, and async handlers for MoreActionsMenu so the
 * component file stays under the 150-line lint limit and the JSX has only
 * presentational concerns.
 */
export function useMoreActionsMenu() {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const threadId = useThreadId();
  const threadProjectId = useThreadProjectId();
  const threadTitle = useThreadSelector((tt) => threadDisplayTitle(tt?.title));
  const threadMode = useThreadSelector((tt) => tt?.mode);
  const threadBranch = useThreadSelector((tt) => (tt ? resolveThreadBranch(tt) : undefined));
  const threadPinned = useThreadSelector((tt) => tt?.pinned);
  const threadStage = useThreadSelector((tt) => tt?.stage);
  const threadWorktreePath = useThreadWorktreePath();
  const isScratchThread = useThreadSelector((tt) => variant.isScratch(tt));
  const hasMessages = useThreadSelector((tt) => (tt?.messages?.length ?? 0) > 0);
  const threadStatus = useThreadStatus();
  const pinThread = useThreadStore((s) => s.pinThread);
  const updateThreadStage = useThreadStore((s) => s.updateThreadStage);
  const deleteScratchThread = useThreadStore((s) => s.deleteScratchThread);
  const project = useProjectById(threadProjectId);
  const projectBranch = useProjectCurrentBranch(threadProjectId);
  const timelineVisible = useUIStore((s) => s.timelineVisible);
  const setTimelineVisible = useUIStore((s) => s.setTimelineVisible);
  const closeRightPanel = useUIStore((s) => s.closeRightPanel);
  const activityActive = useWorkbenchToolActive(
    'activity',
    useUIStore(selectPanelOpen('activity')),
  );

  const [copiedText, copyText] = useCopyToClipboard();
  const [copiedTools, copyTools] = useCopyToClipboard();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [createBranchOpen, setCreateBranchOpen] = useState(false);
  const [createBranchLoading, setCreateBranchLoading] = useState(false);

  const isWorktree = threadMode === 'worktree' && !!threadBranch;
  const isBusy = threadStatus === 'running' || threadStatus === 'setting_up';
  const canConvertToWorktree =
    useThreadSelector((tt) => variant.canConvertToWorktree(tt)) && !isBusy;
  const sourceBranch = threadBranch || projectBranch;
  const showStage = !!threadId && !!threadStage && threadStage !== 'archived' && !isScratchThread;

  const tooltipMenu = useTooltipMenu();

  const handleConvertToWorktree = useCallback(async () => {
    if (!threadId) return;
    const result = await api.convertToWorktree(threadId);
    if (result.isErr()) {
      toastError(result.error);
    } else {
      toast.success(t('toast.convertToWorktreeStarted'));
    }
  }, [threadId, t]);

  const handleCreateBranch = useCallback(
    async (name: string) => {
      if (!name || !threadProjectId) return;
      setCreateBranchLoading(true);
      await (async () => {
        const result = await api.checkout(threadProjectId, name, 'carry', true, threadId);
        if (result.isErr()) toastError(result.error);
        else setCreateBranchOpen(false);
      })().finally(() => setCreateBranchLoading(false));
    },
    [threadProjectId, threadId],
  );

  const handleDeleteConfirm = useCallback(async () => {
    if (!threadId) return;
    const thread = getThreadById(threadId);
    if (!thread) return;
    const title = threadDisplayTitle(thread.title);
    setDeleteLoading(true);
    await (async () => {
      // A refused delete already brought the row back with an error toast.
      if (variant.isScratch(thread)) {
        const deleted = await deleteScratchThread(threadId);
        setDeleteOpen(false);
        if (!deleted) return;
        toast.success(t('toast.threadDeleted', { title }));
        // In the grid the deleted thread's column leaves the grid; stay there.
        if (!isGridShown()) navigate(buildPath('/'));
        return;
      }
      const projId = thread.projectId;
      if (!projId) return;
      const deleted = await useThreadStore.getState().deleteThread(threadId, projId);
      setDeleteOpen(false);
      if (!deleted) return;
      toast.success(t('toast.threadDeleted', { title }));
      if (!isGridShown()) navigate(buildPath(`/projects/${projId}`));
    })().finally(() => setDeleteLoading(false));
  }, [deleteScratchThread, navigate, t, threadId]);

  const handleCopy = useCallback(
    (includeToolCalls: boolean) => {
      if (!threadId) return;
      const messages = getThreadById(threadId)?.messages;
      if (!messages?.length) return;
      const md = threadToMarkdown(messages, includeToolCalls);
      if (includeToolCalls) {
        copyTools(md);
      } else {
        copyText(md);
      }
    },
    [copyText, copyTools, threadId],
  );

  const handleOpenInEditor = useCallback(
    async (editor: Editor) => {
      if (!project) return;
      const folderPath = threadWorktreePath || project.path;
      const result = await api.openInEditor(folderPath, editor);
      if (result.isErr()) {
        toast.error(t('sidebar.openInEditorError', 'Failed to open in editor'));
      }
    },
    [project, threadWorktreePath, t],
  );

  const togglePin = useCallback(() => {
    if (!threadId || !threadProjectId) return;
    const next = !threadPinned;
    pinThread(threadId, threadProjectId, next);
    toast.success(
      next
        ? t('toast.threadPinned', 'Thread pinned')
        : t('toast.threadUnpinned', 'Thread unpinned'),
    );
  }, [pinThread, t, threadId, threadProjectId, threadPinned]);

  const toggleActivity = useCallback(() => {
    toggleTool('activity');
  }, []);

  const toggleTimeline = useCallback(() => {
    setTimelineVisible(!timelineVisible);
  }, [timelineVisible, setTimelineVisible]);

  const handleViewOnBoard = useCallback(() => {
    if (!threadId || !threadProjectId) return;
    closeRightPanel();
    navigate(buildPath(scopedViewPath(`/kanban?highlight=${threadId}`, threadProjectId)));
  }, [navigate, closeRightPanel, threadId, threadProjectId]);

  const handleStageChange = useCallback(
    (stage: NonNullable<typeof threadStage>) => {
      if (!threadId || !threadProjectId || !threadStage || stage === threadStage) return;
      updateThreadStage(threadId, threadProjectId, stage);
      toast.success(
        t('toast.threadMoved', {
          title: threadTitle,
          from: t(stageConfig[threadStage].labelKey),
          to: t(stageConfig[stage].labelKey),
        }),
      );
    },
    [threadId, threadProjectId, threadStage, threadTitle, updateThreadStage, t],
  );

  return {
    threadId,
    threadProjectId,
    threadTitle,
    threadStage,
    hasMessages,
    isWorktree,
    isScratchThread,
    canConvertToWorktree,
    showStage,
    threadPinned,
    sourceBranch,
    activityActive,
    timelineVisible,
    copiedText,
    copiedTools,
    deleteOpen,
    setDeleteOpen,
    deleteLoading,
    createBranchOpen,
    setCreateBranchOpen,
    createBranchLoading,
    tooltipMenu,
    handleConvertToWorktree,
    handleCreateBranch,
    handleDeleteConfirm,
    handleCopy,
    handleOpenInEditor,
    handleStageChange,
    handleViewOnBoard,
    togglePin,
    toggleActivity,
    toggleTimeline,
  };
}
