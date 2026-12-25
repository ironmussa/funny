import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  ArchiveConfirmState,
  DeleteProjectConfirmState,
  DeleteThreadConfirmState,
  RenameProjectState,
} from '@/components/sidebar/SidebarDialogs';
import { toast } from '@/components/ui/toast';
import { readThreadRow } from '@/data/threads/read';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { isThreadPage } from '@/lib/thread-focus';
import { isScratch } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { goToThread } from '@/navigation/go-to-thread';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';

/**
 * Owns the sidebar's destructive-action confirmation state and all the row
 * handlers (select/archive/delete/rename/pin) that ProjectItem and ThreadList
 * receive as props. Bundling them in a hook keeps Sidebar.tsx free of the
 * `toast` dependency.
 */
export function useSidebarActions() {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const archiveThread = useThreadStore((s) => s.archiveThread);
  const renameThread = useThreadStore((s) => s.renameThread);
  const pinThread = useThreadStore((s) => s.pinThread);
  const deleteThread = useThreadStore((s) => s.deleteThread);
  const deleteScratchThread = useThreadStore((s) => s.deleteScratchThread);
  const renameProject = useProjectStore((s) => s.renameProject);
  const deleteProject = useProjectStore((s) => s.deleteProject);
  const closeProject = useProjectStore((s) => s.closeProject);
  const reopenProject = useProjectStore((s) => s.reopenProject);

  const [archiveConfirm, setArchiveConfirm] = useState<ArchiveConfirmState | null>(null);
  const [deleteThreadConfirm, setDeleteThreadConfirm] = useState<DeleteThreadConfirmState | null>(
    null,
  );
  const [renameProjectState, setRenameProjectState] = useState<RenameProjectState | null>(null);
  const [deleteProjectConfirm, setDeleteProjectConfirm] =
    useState<DeleteProjectConfirmState | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [issuesProjectId, setIssuesProjectId] = useState<string | null>(null);

  const handleArchiveConfirm = useCallback(async () => {
    if (!archiveConfirm) return;
    setActionLoading(true);
    const { threadId, projectId } = archiveConfirm;
    const wasOpenPage = isThreadPage(threadId);
    await (async () => {
      await archiveThread(threadId, projectId);
      setArchiveConfirm(null);
      toast.success(t('toast.threadArchived'));
      if (wasOpenPage) navigate(buildPath(`/projects/${projectId}`));
    })().finally(() => setActionLoading(false));
  }, [archiveConfirm, archiveThread, t, navigate]);

  const handleDeleteThreadConfirm = useCallback(
    async (opts: { deleteBranch?: boolean } = {}) => {
      if (!deleteThreadConfirm) return;
      const { threadId, projectId, title, isScratch: confirmScratch } = deleteThreadConfirm;
      const thread = readThreadRow(threadId);
      const scratch = confirmScratch ?? isScratch(thread);
      const wasOpenPage = isThreadPage(threadId);

      // Close the modal up-front. deleteThread is already optimistic (sync UI
      // updates + fire-and-forget API), so showing a loading spinner mid-exit
      // animation makes the button content swap during the fade-out and reads
      // as a flicker.
      setDeleteThreadConfirm(null);

      // Leave the deleted thread's URL before optimistic store removal. While
      // the URL still points at /scratch/:id (or a project thread route),
      // useRouteSync sees selectedThreadId cleared and tries to re-load the
      // thread — which trips the circuit breaker once enough follow-up
      // requests fail.
      if (wasOpenPage) {
        navigate(buildPath(scratch || !projectId ? '/' : `/projects/${projectId}`));
      }

      // A refused delete already brought the row back with an error toast.
      if (scratch) {
        if (await deleteScratchThread(threadId)) toast.success(t('toast.threadDeleted', { title }));
        return;
      }

      // No separate worktree removal here: after deleting the row the server
      // asks the thread's runner to remove the worktree, and the branch when
      // the dialog's checkbox is set (track-funny-actions). A prior
      // `DELETE /worktrees` from here kept the row visible for the whole (slow,
      // on NTFS tens of seconds) removal, so a second click raced it and the
      // first delete came back as a 404.
      if (await deleteThread(threadId, projectId, { deleteBranch: opts.deleteBranch })) {
        toast.success(t('toast.threadDeleted', { title }));
      }
    },
    [deleteThreadConfirm, deleteThread, deleteScratchThread, t, navigate],
  );

  const handleRenameProjectConfirm = useCallback(async () => {
    if (!renameProjectState) return;
    const { projectId, newName } = renameProjectState;
    if (!newName.trim()) {
      toast.error('Project name cannot be empty');
      return;
    }
    setActionLoading(true);
    await renameProject(projectId, newName.trim())
      .then(() => {
        setRenameProjectState(null);
        toast.success(t('toast.projectRenamed', { name: newName.trim() }));
      })
      .catch((error: any) => {
        toast.error(error.message || 'Failed to rename project');
      })
      .finally(() => setActionLoading(false));
  }, [renameProjectState, renameProject, t]);

  const handleDeleteProjectConfirm = useCallback(async () => {
    if (!deleteProjectConfirm) return;
    const { projectId, name } = deleteProjectConfirm;
    setDeleteProjectConfirm(null);
    // A refused delete already brought the row back with an error toast.
    if (!(await deleteProject(projectId))) return;
    toast.success(t('toast.projectDeleted', { name }));
    navigate(buildPath('/'));
  }, [deleteProjectConfirm, deleteProject, t, navigate]);

  const handleSelectThread = useCallback(
    async (projectId: string, threadId: string) => {
      const thread = readThreadRow(threadId);
      // Reading a conversation must not depend on its directory or branch existing.
      goToThread(navigate, thread ?? { id: threadId, projectId, isScratch: false });
    },
    [navigate],
  );

  const handleArchiveThread = useCallback((projectId: string, threadId: string, title: string) => {
    const th = readThreadRow(threadId);
    setArchiveConfirm({
      threadId,
      projectId,
      title,
      isWorktree: th?.mode === 'worktree' && !!th?.branch && th?.provider !== 'external',
    });
  }, []);

  const handleRenameThread = useCallback(
    (projectId: string, threadId: string, newTitle: string) => {
      renameThread(threadId, projectId, newTitle);
    },
    [renameThread],
  );

  const handlePinThread = useCallback(
    (projectId: string, threadId: string, pinned: boolean) => {
      pinThread(threadId, projectId, pinned);
    },
    [pinThread],
  );

  const handleDeleteThread = useCallback((projectId: string, threadId: string, title: string) => {
    const th = readThreadRow(threadId);
    const isWorktree = th?.mode === 'worktree' && !!th?.branch && th?.provider !== 'external';
    setDeleteThreadConfirm({
      threadId,
      projectId,
      title,
      isScratch: isScratch(th),
      isWorktree,
      worktreePath: isWorktree ? th?.worktreePath : undefined,
      branchName: isWorktree ? th?.branch : undefined,
    });
  }, []);

  const handleArchiveThreadFromList = useCallback(
    (threadId: string, projectId: string, title: string, isWorktree: boolean) => {
      setArchiveConfirm({ threadId, projectId, title, isWorktree });
    },
    [],
  );

  const handleDeleteThreadFromList = useCallback(
    (threadId: string, projectId: string, title: string, isWorktree: boolean) => {
      const th = readThreadRow(threadId);
      setDeleteThreadConfirm({
        threadId,
        projectId,
        title,
        isScratch: isScratch(th),
        isWorktree,
        worktreePath: isWorktree ? th?.worktreePath : undefined,
        branchName: isWorktree ? th?.branch : undefined,
      });
    },
    [],
  );

  const handleRenameProject = useCallback((projectId: string, currentName: string) => {
    setRenameProjectState({ projectId, currentName, newName: currentName });
  }, []);

  const handleDeleteProject = useCallback((projectId: string, name: string) => {
    setDeleteProjectConfirm({ projectId, name });
  }, []);

  const handleCloseProject = useCallback(
    async (projectId: string, name: string) => {
      const wasSelected = useProjectStore.getState().selectedProjectId === projectId;
      await closeProject(projectId);
      toast.success(t('toast.projectClosed', { name }));
      if (wasSelected) navigate(buildPath('/'));
    },
    [closeProject, t, navigate],
  );

  const handleReopenProject = useCallback(
    async (projectId: string, name: string) => {
      await reopenProject(projectId);
      toast.success(t('toast.projectReopened', { name }));
    },
    [reopenProject, t],
  );

  const handleShowIssues = useCallback((projectId: string) => {
    setIssuesProjectId(projectId);
  }, []);

  return {
    // confirm state + setters (passed to SidebarDialogs)
    archiveConfirm,
    setArchiveConfirm,
    deleteThreadConfirm,
    setDeleteThreadConfirm,
    renameProjectState,
    setRenameProjectState,
    deleteProjectConfirm,
    setDeleteProjectConfirm,
    actionLoading,
    issuesProjectId,
    setIssuesProjectId,

    // confirm handlers
    handleArchiveConfirm,
    handleDeleteThreadConfirm,
    handleRenameProjectConfirm,
    handleDeleteProjectConfirm,

    // row handlers
    handleSelectThread,
    handleArchiveThread,
    handleArchiveThreadFromList,
    handleRenameThread,
    handlePinThread,
    handleDeleteThread,
    handleDeleteThreadFromList,
    handleRenameProject,
    handleDeleteProject,
    handleCloseProject,
    handleReopenProject,
    handleShowIssues,
  };
}
