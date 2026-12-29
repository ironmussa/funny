import { type ReactNode, useMemo } from 'react';

import { ReviewPaneContext, type ReviewPaneContextValue } from './review-pane-context';
import { ReviewExpandedDiff, ReviewPaneDialogs } from './ReviewPaneOverlays';
import { useReviewPaneModel } from './use-review-pane-model';

/**
 * Lifts the whole "review pane" state out of ReviewPane.tsx so multiple dockview
 * panels (Changes / History / Stash / PRs) can render against the same instance.
 * Also renders the two global overlays (DiffViewerModal, ReviewDialogs) which
 * Radix-portal to document.body and therefore can live anywhere in the tree.
 */
export function ReviewPaneStateProvider({ children }: { children: ReactNode }) {
  const {
    effectiveThreadId,
    projectModeId,
    threadProjectId,
    selectedProjectId,
    basePath,
    isWorktree,
    baseBranch,
    threadBranch,
    currentBranch,
    isAgentRunning,
    gitStatus,
    prThreads,
    unpushedCommitCount,
    remoteCheckProjectId,
    reviewPaneOpen,
    reviewSubTab,
    closeRightPanel,
    confirmDialog,
    setConfirmDialog,
    review,
    refreshAll,
    // Sync the active sub-tab with the URL query param. Kept in the shared
    // model so that dockview tab clicks (which call this) and URL navigation
    // share one source of truth.
    setReviewSubTab,
    // A non-owner viewer (necessarily a `steer` sharee — `view` sharees can't
    // open the pane) gets a read-only review pane. In project-mode (no thread
    // owner) or while auth loads, this is false, so the owner never loses
    // write controls.
    viewerReadOnly,
    openOnHost,
    expanded,
  } = useReviewPaneModel();

  const value = useMemo<ReviewPaneContextValue>(
    () => ({
      ...review,
      effectiveThreadId,
      projectModeId,
      threadProjectId,
      selectedProjectId,
      basePath,
      isWorktree,
      baseBranch,
      threadBranch,
      currentBranch,
      isAgentRunning,
      gitStatus,
      prThreads,
      unpushedCommitCount,
      remoteCheckProjectId,
      reviewPaneOpen,
      reviewSubTab,
      closeRightPanel,
      setReviewSubTab,
      refreshAll,
      confirmDialog,
      setConfirmDialog,
      viewerReadOnly,
      openOnHost,
    }),
    [
      review,
      effectiveThreadId,
      projectModeId,
      threadProjectId,
      selectedProjectId,
      basePath,
      isWorktree,
      baseBranch,
      threadBranch,
      currentBranch,
      isAgentRunning,
      gitStatus,
      prThreads,
      unpushedCommitCount,
      remoteCheckProjectId,
      reviewPaneOpen,
      reviewSubTab,
      closeRightPanel,
      setReviewSubTab,
      refreshAll,
      confirmDialog,
      setConfirmDialog,
      viewerReadOnly,
      openOnHost,
    ],
  );

  return (
    <ReviewPaneContext.Provider value={value}>
      {children}
      {/* Both overlays Radix-portal to document.body, so positioning them here
          is fine regardless of where the tabs render. */}
      <ReviewExpandedDiff
        review={review}
        expanded={expanded}
        basePath={basePath}
        prThreads={prThreads}
        viewerReadOnly={viewerReadOnly}
      />
      <ReviewPaneDialogs
        review={review}
        confirmDialog={confirmDialog}
        setConfirmDialog={setConfirmDialog}
        threadBranch={threadBranch}
        baseBranch={baseBranch}
        currentBranch={currentBranch}
        remoteCheckProjectId={remoteCheckProjectId}
        basePath={basePath}
      />
    </ReviewPaneContext.Provider>
  );
}
