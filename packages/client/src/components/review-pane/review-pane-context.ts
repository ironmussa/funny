import { createContext, useContext } from 'react';

import type { useOpenThreadGitStatus } from '@/data/git-status/hooks';
import type { ProjectGitStatus } from '@/data/git-status/keys';
import type { usePRDetail } from '@/data/pull-requests/hooks';
import type { useReviewState } from '@/hooks/use-review-state';
import type { ReviewSubTab } from '@/stores/ui-store';

import type { ConfirmDialogState } from './ReviewDialogs';

/**
 * Context that exposes all the state ReviewPane used to own. Kept in a leaf
 * type-only module so Vite HMR on overlays/dialogs (`VirtualDiff`, etc.) never
 * recreates `ReviewPaneContext` and breaks lazily-loaded panels (`WorktreesPanel`,
 * `MergeQueuePanel`, `ChangesPanel`).
 */
export type ReviewPaneContextValue = ReturnType<typeof useReviewState> & {
  // Inputs we threaded into useReviewState — kept around because some children
  // need them directly (StashTab needs `isAgentRunning`, ReviewChangesTab needs
  // gitStatus / baseBranch / etc.).
  effectiveThreadId: string | undefined;
  /** The project shown when no thread is open. */
  projectModeId: string | null;
  threadProjectId: string | undefined;
  selectedProjectId: string | null;
  basePath: string;
  isWorktree: boolean;
  baseBranch: string | undefined;
  threadBranch: string | undefined;
  currentBranch: string | undefined;
  isAgentRunning: boolean;
  gitStatus: NonNullable<ReturnType<typeof useOpenThreadGitStatus>> | ProjectGitStatus | undefined;
  prThreads: ReturnType<typeof usePRDetail>['threads'];
  unpushedCommitCount: number;
  remoteCheckProjectId: string | null;
  // UI store-derived
  reviewPaneOpen: boolean;
  reviewSubTab: ReviewSubTab;
  closeRightPanel: () => void;
  setReviewSubTab: (tab: ReviewSubTab) => void;
  refreshAll: () => Promise<void>;
  // Local UI state
  confirmDialog: ConfirmDialogState | null;
  setConfirmDialog: React.Dispatch<React.SetStateAction<ConfirmDialogState | null>>;
  /**
   * True when the current viewer is a NON-OWNER sharee (thread-sharing-steer):
   * the review pane is READ-ONLY for them. A `view` sharee can't even open the
   * pane (gated upstream in ProjectHeader), so in practice this flags a `steer`
   * sharee. Every git WRITE is owner-only server-side; this just hides the write
   * affordances so a steer sharee sees a clean read-only diff view.
   */
  viewerReadOnly: boolean;
  /** False for a sandbox thread: its files are not on this machine, so no
   *  external editor / file manager (`canOpenOnHost`). */
  openOnHost: boolean;
};

export const ReviewPaneContext = createContext<ReviewPaneContextValue | null>(null);

export function useReviewPaneContext(): ReviewPaneContextValue {
  const ctx = useContext(ReviewPaneContext);
  if (!ctx) {
    throw new Error(
      'useReviewPaneContext must be used inside <ReviewPaneStateProvider>. ' +
        'Wrap the right-pane subtree with the provider so all 4 tabs share state.',
    );
  }
  return ctx;
}
