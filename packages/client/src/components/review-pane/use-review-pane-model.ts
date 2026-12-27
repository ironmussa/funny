import type { FileDiffSummary } from '@funny/shared';
import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { useThreadWorkspaceFields } from '@/components/commit-graph/use-graph-git-context';
import { resolveBasePath } from '@/components/review-pane/resolve-base-path';
import { isGitToolPanelId } from '@/components/workbench/workbench-controller';
import { fetchForThread, fetchProjectStatus, fetchForProject } from '@/data/git/actions';
import { useOpenThreadGitStatus, useProjectGitStatus } from '@/data/git/hooks';
import { useProjectCurrentBranch, useProjects } from '@/data/projects/hooks';
import { usePRDetail } from '@/data/pull-requests/hooks';
import { useWorktreeMissing } from '@/data/worktree-state/hooks';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useReviewState } from '@/hooks/use-review-state';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { useThreadById } from '@/lib/thread-selectors';
import { canLoadGitHistory, canOpenOnHost, hasOwnCheckout } from '@/lib/thread-variant';
import { resolveThreadBranch } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import {
  useThreadProjectId,
  useThreadSelector,
  useThreadStatus,
  useThreadWorktreePath,
} from '@/stores/thread-context';
import { selectRightPaneOpen, useUIStore, type ReviewSubTab } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

import { expandedFileIcon } from './review-pane-props';
import { useConfirmDialog } from './use-confirm-dialog';

/**
 * The review pane's state model, shared by `ReviewPane` (single panel) and
 * `ReviewPaneStateProvider` (dockview panels): what the pane is looking at
 * (thread vs project mode, git context, base path, branches, git status), the
 * aggregated review state, URL sub-tab sync and the expanded-diff overlay.
 */

type LightThread = ReturnType<typeof useThreadById>;

/**
 * Git identity of the targeted thread (`null` in project mode). Prefers the
 * heavy thread data, falling back to the lightweight sidebar index.
 */
function resolveGitThread(
  effectiveThreadId: string | undefined,
  threadProjectId: string | undefined,
  threadIsScratch: boolean | undefined,
  lightThread: LightThread,
  workspace: ReturnType<typeof useThreadWorkspaceFields>,
) {
  if (!effectiveThreadId) return null;
  return {
    projectId: threadProjectId ?? lightThread?.projectId ?? '',
    isScratch: threadIsScratch ?? lightThread?.isScratch,
    ...workspace,
  };
}

function buildGitContextKey(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  targetProjectId: string | null | undefined,
): string {
  return `${effectiveThreadId || projectModeId || ''}::${targetProjectId ?? ''}`;
}

// `useThreadWorktreePath` / `useThreadProjectId` read the heavy `threadDataById`
// map, which loads ~1-2s AFTER `selectedThreadId` flips on click. During that
// window — or when a thread is opened without a project selected in the sidebar
// (Activity / All-threads / direct URL) — both are undefined and basePath would
// collapse to '', so file-open actions sent a repo-relative path that 404s
// against `/files/read` (which needs an absolute path). The lightweight
// `threadsById` index (sidebar) always carries projectId + worktreePath for the
// selected thread, so use it as an immediate fallback.
function useReviewBasePath(
  lightThread: LightThread,
  threadProjectId: string | undefined,
  selectedProjectId: string | null,
): string {
  const worktreePath = useThreadWorktreePath();
  const projectsForPath = useProjects();
  return useMemo(
    () =>
      resolveBasePath({
        worktreePath,
        lightThread,
        threadProjectId,
        selectedProjectId,
        projects: projectsForPath,
      }),
    [worktreePath, lightThread, threadProjectId, selectedProjectId, projectsForPath],
  );
}

/** The pane thread's git facts, and whether it has a git history to read yet. */
function useGitThreadContext(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  threadProjectId: string | undefined,
  lightThread: LightThread,
) {
  const threadIsScratch = useThreadSelector((t) => t?.isScratch);
  const gitThread = resolveGitThread(
    effectiveThreadId,
    threadProjectId,
    threadIsScratch,
    lightThread,
    useThreadWorkspaceFields(effectiveThreadId),
  );
  return { gitThread, hasGitContext: !!projectModeId || canLoadGitHistory(gitThread) };
}

/** Which thread / project the right pane targets and its git context. */
function useReviewGitTarget() {
  const selectedProjectId = useRightPaneProjectId();

  // selectedThreadId updates immediately on thread click (before the thread
  // data loads), so git fetches start ~1-2s sooner than waiting for activeThread.
  // In the grid view this follows the grid-selected thread instead.
  const selectedThreadId = useFocusedThreadId();
  const effectiveThreadId = selectedThreadId || undefined;
  const projectModeId = !effectiveThreadId ? selectedProjectId : null;

  const threadProjectId = useThreadProjectId();
  const lightThread = useThreadById(selectedThreadId ?? undefined);
  const { gitThread, hasGitContext } = useGitThreadContext(
    effectiveThreadId,
    projectModeId,
    threadProjectId,
    lightThread,
  );
  // The project whose git state backs the pane: the selected project in
  // project mode, otherwise the active thread's project (worktrees share git
  // config with the project).
  const targetProjectId = projectModeId ?? gitThread?.projectId;
  const basePath = useReviewBasePath(lightThread, threadProjectId, selectedProjectId);
  // A local-mode thread shares its project's checkout (and so its git status).
  const localThreadProjectId =
    effectiveThreadId && lightThread?.mode === 'local' ? (gitThread?.projectId ?? null) : null;

  return {
    selectedProjectId,
    effectiveThreadId,
    projectModeId,
    threadProjectId,
    targetProjectId,
    hasGitContext,
    localThreadProjectId: localThreadProjectId || null,
    gitContextKey: buildGitContextKey(effectiveThreadId, projectModeId, targetProjectId),
    basePath,
  };
}

/**
 * A non-owner viewer (a `steer` sharee — `view` sharees can't open the pane)
 * gets a read-only review pane: git writes are owner-only (thread-sharing-steer).
 */
function useViewerReadOnly(): boolean {
  const selfUserId = useAuthStore((s) => s.user?.id ?? null);
  const threadOwnerId = useThreadSelector((t) => t?.userId ?? null);
  return !!selfUserId && !!threadOwnerId && threadOwnerId !== selfUserId;
}

function useReviewBranches(targetProjectId: string | null | undefined) {
  const isWorktree = useThreadSelector((t) => t?.mode === 'worktree');
  const baseBranch = useThreadSelector((t) => t?.baseBranch);
  // Worktree and sandbox threads track their own branch; local threads share
  // the project's working directory, so their "current branch" is the project's.
  const threadBranch = useThreadSelector((t) => {
    if (!t) return undefined;
    if (!hasOwnCheckout(t)) return undefined;
    return resolveThreadBranch(t);
  });
  const projectBranch = useProjectCurrentBranch(targetProjectId);
  return { isWorktree, baseBranch, threadBranch, currentBranch: threadBranch || projectBranch };
}

/**
 * The git status the pane shows: the thread's, or the project's in project
 * mode. A local-mode thread works in its project's checkout, so until its own
 * status arrives (a thread just created) the project's stands in for it,
 * instead of the pull / push badges vanishing for a moment.
 */
function useReviewGitStatus(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  localThreadProjectId: string | null,
) {
  const threadGitStatus = useOpenThreadGitStatus(effectiveThreadId);
  const projectGitStatus = useProjectGitStatus(
    threadGitStatus ? null : (projectModeId ?? localThreadProjectId),
  );
  return threadGitStatus ?? projectGitStatus;
}

function deriveGitStatusFields(
  gitStatus: ReturnType<typeof useReviewGitStatus>,
  targetProjectId: string | null | undefined,
) {
  return {
    /** Project id for PR / CI lookups ('' when there is none). */
    projectId: targetProjectId ?? '',
    prNumber: gitStatus?.prNumber ?? undefined,
    prUrl: gitStatus?.prUrl ?? undefined,
    unpushedCommitCount: gitStatus?.unpushedCommitCount ?? 0,
    // remoteCheckProjectId resolves either the project-mode id or the active
    // thread's project (worktrees share git config with the project).
    remoteCheckProjectId: targetProjectId ?? null,
  };
}

/** Everything the review pane needs to know about its target. */
function useReviewPaneTarget() {
  const target = useReviewGitTarget();
  const viewerReadOnly = useViewerReadOnly();
  const openOnHost = useThreadSelector((t) => canOpenOnHost(t));
  const branches = useReviewBranches(target.targetProjectId);
  const isAgentRunning = useThreadStatus() === 'running';
  const gitStatus = useReviewGitStatus(
    target.effectiveThreadId,
    target.projectModeId,
    target.localThreadProjectId,
  );
  const worktreeMissing = useWorktreeMissing(target.effectiveThreadId);
  const statusFields = deriveGitStatusFields(gitStatus, target.targetProjectId);
  const { threads: prThreads } = usePRDetail(
    statusFields.projectId || undefined,
    statusFields.prNumber,
  );
  return {
    ...target,
    ...branches,
    ...statusFields,
    viewerReadOnly,
    openOnHost,
    isAgentRunning,
    gitStatus,
    worktreeMissing,
    prThreads,
  };
}

/**
 * Sets the active review sub-tab and mirrors it into the `?tab=` query param.
 * The entry keeps its state, which names the open layers on a phone.
 */
function useReviewSubTabNavigation() {
  const navigate = useNavigate();
  const { pathname, search: locationSearch, state } = useLocation();
  const setReviewSubTabStore = useUIStore((s) => s.setReviewSubTab);
  return useCallback(
    (tab: ReviewSubTab) => {
      setReviewSubTabStore(tab);
      const params = new URLSearchParams(locationSearch);
      if (tab === 'changes') {
        params.delete('tab');
      } else {
        params.set('tab', tab);
      }
      const search = params.toString();
      navigate(`${pathname}${search ? `?${search}` : ''}`, { replace: true, state });
    },
    [setReviewSubTabStore, pathname, locationSearch, state, navigate],
  );
}

/**
 * The toolbar's ⟳ button: `refresh` (from the review hook) only reloads the
 * file diffs — it does NOT re-fetch the unpushed/unpulled counts. So the sync
 * badges stay a stale snapshot (e.g. unpushed shows 5 but unpulled stays 0
 * even after origin advanced). Compose a refresh that ALSO force-fetches git
 * status so clicking refresh updates the badges, mirroring what pull/fetch do.
 */
function useRefreshAll({
  effectiveThreadId,
  projectModeId,
  threadProjectId,
  refresh,
}: {
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  threadProjectId: string | undefined;
  refresh: () => Promise<void> | void;
}) {
  return useCallback(async () => {
    if (effectiveThreadId) {
      void fetchForThread(effectiveThreadId, true);
      if (threadProjectId) void fetchForProject(threadProjectId, true);
    } else if (projectModeId) {
      void fetchProjectStatus(projectModeId, true);
      void fetchForProject(projectModeId, true);
    }
    await refresh();
  }, [effectiveThreadId, projectModeId, threadProjectId, refresh]);
}

/**
 * Props for the expanded-diff overlay, computed once per render. The select /
 * close callbacks are stable to avoid re-rendering ExpandedDiffView.
 */
function useExpandedDiff({
  expandedFile,
  setExpandedFile,
  setSelectedFile,
  loadDiffForFile,
  summaries,
  diffCache,
}: {
  expandedFile: string | null;
  setExpandedFile: (path: string | null) => void;
  setSelectedFile: (path: string | null) => void;
  loadDiffForFile: (path: string) => Promise<void>;
  summaries: FileDiffSummary[];
  diffCache: Map<string, string>;
}) {
  const onFileSelect = useCallback(
    (path: string) => {
      setExpandedFile(path);
      setSelectedFile(path);
      loadDiffForFile(path);
    },
    [loadDiffForFile, setExpandedFile, setSelectedFile],
  );

  const onClose = useCallback(() => setExpandedFile(null), [setExpandedFile]);

  const summary = expandedFile ? summaries.find((s) => s.path === expandedFile) : undefined;
  const diffContent = expandedFile ? diffCache.get(expandedFile) : undefined;
  return { onFileSelect, onClose, summary, diffContent, Icon: expandedFileIcon(summary) };
}

/**
 * The whole review-pane state: target resolution, UI-store flags, the
 * aggregated review state (8 hooks + selection state + lifecycle effects),
 * the confirm dialog, refresh/sub-tab actions and the expanded-diff overlay.
 */
export function useReviewPaneModel() {
  // ── Stores ──
  // On desktop the git tools are workbench tabs (openspec `unified-tool-workbench`):
  // the review is "open" while any of them is; on mobile it is the review overlay.
  const workbenchEnabled = useWorkbenchStore((s) => s.enabled);
  const gitToolOpen = useWorkbenchStore((s) => s.openPanelIds.some(isGitToolPanelId));
  const legacyCloseRightPanel = useUIStore((s) => s.closeRightPanel);
  const legacyReviewPaneOpen = useUIStore(selectRightPaneOpen);
  const reviewPaneOpen = workbenchEnabled ? gitToolOpen : legacyReviewPaneOpen;
  // A workbench tab is closed only by the user: the review's own "close when
  // done" (a finished workflow on a clean tree) applies to the mobile overlay.
  const closeRightPanel = useCallback(() => {
    if (!workbenchEnabled) legacyCloseRightPanel();
  }, [legacyCloseRightPanel, workbenchEnabled]);
  const reviewSubTab = useUIStore((s) => s.reviewSubTab);

  const target = useReviewPaneTarget();

  // ── UI-local state (orchestrator-only) ──
  const { confirmDialog, setConfirmDialog } = useConfirmDialog({
    threadId: target.effectiveThreadId,
    projectModeId: target.projectModeId,
  });

  const review = useReviewState({
    effectiveThreadId: target.effectiveThreadId,
    projectModeId: target.projectModeId,
    hasGitContext: target.hasGitContext,
    gitContextKey: target.gitContextKey,
    threadProjectId: target.threadProjectId,
    selectedProjectId: target.selectedProjectId,
    baseBranch: target.baseBranch,
    threadBranch: target.threadBranch,
    currentBranch: target.currentBranch,
    basePath: target.basePath,
    isAgentRunning: target.isAgentRunning,
    gitStatus: target.gitStatus,
    unpushedCommitCount: target.unpushedCommitCount,
    remoteCheckProjectId: target.remoteCheckProjectId,
    reviewPaneOpen,
    reviewSubTab,
    closeRightPanel,
    setConfirmDialog,
  });

  const refreshAll = useRefreshAll({
    effectiveThreadId: target.effectiveThreadId,
    projectModeId: target.projectModeId,
    threadProjectId: target.threadProjectId,
    refresh: review.refresh,
  });

  // ── Sync active sub-tab with URL query param ──
  const setReviewSubTab = useReviewSubTabNavigation();

  const expanded = useExpandedDiff(review);

  return {
    ...target,
    reviewPaneOpen,
    reviewSubTab,
    closeRightPanel,
    confirmDialog,
    setConfirmDialog,
    review,
    refreshAll,
    setReviewSubTab,
    expanded,
  };
}
