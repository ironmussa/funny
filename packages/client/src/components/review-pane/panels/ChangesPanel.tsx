import { useTranslation } from 'react-i18next';

import { ActionsTab } from '@/components/ActionsTab';
import { CommitGraphTab } from '@/components/CommitGraphTab';
import { useDockPanelVisible } from '@/components/dockview/panel-visibility';
import { GitHubProjectGate } from '@/components/GitHubProjectGate';
import { IssuesTab } from '@/components/IssuesTab';
import { PullRequestsTab } from '@/components/PullRequestsTab';
import { useGitSafetyPoll } from '@/hooks/use-git-safety-poll';
import { useViewSwitch } from '@/hooks/use-view-switch';
import { useUIStore } from '@/stores/ui-store';

import { useReviewPaneContext } from '../review-pane-context';
import { buildBranchBar, fileCountLabel } from '../review-pane-props';
import { ReviewChangesTabContent } from '../ReviewChangesTab';
import { StashTab } from '../StashTab';

/** Dockview panel: Changes — the bulk of ReviewPane (file tree + commit draft).
 * The ensure-loaded refresh lives in useDiffData (keyed on context + git-status
 * snapshot); this panel is purely presentational. */
export function ChangesPanel() {
  const { t } = useTranslation();
  const ctx = useReviewPaneContext();
  const { open: openView } = useViewSwitch();
  const shown = useDockPanelVisible(ctx.reviewSubTab === 'changes');
  useGitSafetyPoll(ctx.effectiveThreadId, ctx.projectModeId, shown && ctx.reviewPaneOpen);

  return (
    <div className="flex h-full w-full flex-col text-xs">
      <ReviewChangesTabContent
        truncatedInfo={ctx.truncatedInfo}
        summaries={ctx.summaries}
        branchBar={buildBranchBar(ctx.gitStatus, ctx.remoteCheckProjectId ?? '', ctx.currentBranch)}
        search={{
          query: ctx.fileSearch,
          onQueryChange: ctx.setFileSearch,
          placeholder: t('review.searchFiles', 'Filter files…'),
          totalMatches: ctx.filteredDiffs.length,
          resultLabel: fileCountLabel(t, ctx.filteredDiffs.length, ctx.summaries.length),
          caseSensitive: ctx.fileSearchCaseSensitive,
          onCaseSensitiveChange: ctx.setFileSearchCaseSensitive,
          onClose: ctx.fileSearch ? () => ctx.setFileSearch('') : undefined,
          autoFocus: false,
          testIdPrefix: 'review-file-filter',
        }}
        toolbar={{
          refresh: ctx.refreshAll,
          loading: ctx.loading,
          handlePull: ctx.handlePull,
          handleFetchOrigin: ctx.handleFetchOrigin,
          pullInProgress: ctx.pullInProgress,
          fetchInProgress: ctx.fetchInProgress,
          handlePushOnly: ctx.handlePushOnly,
          pushInProgress: ctx.pushInProgress,
          remoteUrl: ctx.remoteUrl,
          setPublishDialogOpen: ctx.setPublishDialogOpen,
          unpushedCommitCount: ctx.unpushedCommitCount,
          threadBranch: ctx.threadBranch,
          baseBranch: ctx.baseBranch,
          isOnDifferentBranch: ctx.isOnDifferentBranch,
          openMergeDialog: ctx.openMergeDialog,
          mergeInProgress: ctx.mergeInProgress,
          setPrDialog: ctx.setPrDialog,
          summaries: ctx.summaries,
          checkedFiles: ctx.checkedFiles,
          handleStageSelected: ctx.handleStageSelected,
          handleUnstageAll: ctx.handleUnstageAll,
          handleStashSelected: ctx.handleStashSelected,
          handleDiscardAll: ctx.handleDiscardAll,
          handleIgnoreFiles: ctx.handleIgnoreFiles,
          actionInProgress: ctx.actionInProgress,
          stashInProgress: ctx.stashInProgress,
          gitStatus: ctx.gitStatus,
          isAgentRunning: ctx.isAgentRunning,
          readOnly: ctx.viewerReadOnly,
          onOpenCodeTour: ctx.effectiveThreadId
            ? () => {
                useUIStore.getState().setSelectedCodeTourThreadId(ctx.effectiveThreadId!);
                openView('code-tours');
              }
            : undefined,
        }}
        filesPanel={{
          summaries: ctx.summaries,
          filteredDiffs: ctx.filteredDiffs,
          checkedCount: ctx.checkedCount,
          totalCount: ctx.totalCount,
          toggleAll: ctx.toggleAll,
          hasFolders: ctx.hasFolders,
          allFoldersCollapsed: ctx.allFoldersCollapsed,
          collapsedFolders: ctx.collapsedFolders,
          handleCollapseAllFolders: ctx.handleCollapseAllFolders,
          handleExpandAllFolders: ctx.handleExpandAllFolders,
          loading: ctx.loading,
          loadError: ctx.loadError,
          loadErrorMessage: ctx.loadErrorMessage,
          refresh: ctx.refresh,
          fileSearch: ctx.fileSearch,
          treeRows: ctx.treeRows,
          selectedFile: ctx.selectedFile,
          setSelectedFile: ctx.setSelectedFile,
          expandedFile: ctx.expandedFile,
          setExpandedFile: ctx.setExpandedFile,
          loadDiffForFile: ctx.loadDiffForFile,
          checkedFiles: ctx.checkedFiles,
          toggleFile: ctx.toggleFile,
          toggleFolder: ctx.toggleFolder,
          toggleSubmodule: ctx.toggleSubmodule,
          expandedSubmodules: ctx.expandedSubmodules,
          fileSelectionState: ctx.fileSelectionState,
          setFileSelectionState: ctx.setFileSelectionState,
          setSelectAllSignal: ctx.setSelectAllSignal,
          setDeselectAllSignal: ctx.setDeselectAllSignal,
          handleStageFile: ctx.handleStageFile,
          handleUnstageFile: ctx.handleUnstageFile,
          handleRevertFile: ctx.handleRevertFile,
          handleDiscardFolder: ctx.handleDiscardFolder,
          handleIgnore: ctx.handleIgnore,
          handleCopyPath: ctx.handleCopyPath,
          handleOpenDirectory: ctx.handleOpenDirectory,
          basePath: ctx.basePath,
          readOnly: ctx.viewerReadOnly,
          openOnHost: ctx.openOnHost,
        }}
        commitDraft={{
          summaries: ctx.summaries,
          commitInProgress: ctx.commitInProgress,
          commitTitle: ctx.commitTitle,
          commitBody: ctx.commitBody,
          setCommitTitle: ctx.setCommitTitle,
          setCommitBody: ctx.setCommitBody,
          generatingMsg: ctx.generatingMsg,
          handleGenerateCommitMsg: ctx.handleGenerateCommitMsg,
          selectedAction: ctx.selectedAction,
          setSelectedAction: ctx.setSelectedAction,
          actionInProgress: ctx.actionInProgress,
          isOnDifferentBranch: ctx.isOnDifferentBranch,
          gitStatus: ctx.gitStatus,
          canCommit: ctx.canCommit,
          handleCommitAction: ctx.handleCommitAction,
          isAgentRunning: ctx.isAgentRunning,
          effectiveThreadId: ctx.effectiveThreadId,
          hasRebaseConflict: ctx.hasRebaseConflict,
          baseBranch: ctx.baseBranch,
          isWorktree: ctx.isWorktree,
          handleOpenInEditorConflict: ctx.handleOpenInEditorConflict,
          handleAskAgentResolve: ctx.handleAskAgentResolve,
          readOnly: ctx.viewerReadOnly,
        }}
      />
    </div>
  );
}

/** Dockview panel: Graph — branch-graph history view. */
export function GraphPanel() {
  const ctx = useReviewPaneContext();
  const shown = useDockPanelVisible(ctx.reviewSubTab === 'graph');
  return (
    <div className="flex h-full w-full flex-col text-xs">
      <CommitGraphTab visible={shown && ctx.reviewPaneOpen} />
    </div>
  );
}

/** Dockview panel: Stash — reads stash state from context. */
export function StashPanel() {
  const ctx = useReviewPaneContext();
  return (
    <div className="flex h-full w-full flex-col text-xs">
      <StashTab
        stash={ctx.stash}
        currentBranch={ctx.currentBranch}
        isAgentRunning={ctx.isAgentRunning}
        onRequestDrop={(stashIndex) => ctx.setConfirmDialog({ type: 'drop-stash', stashIndex })}
      />
    </div>
  );
}

/** Dockview panel: Pull Requests — self-contained. */
export function PRsPanel() {
  const ctx = useReviewPaneContext();
  const shown = useDockPanelVisible(ctx.reviewSubTab === 'prs');
  return (
    <div className="flex h-full w-full flex-col text-xs">
      <PullRequestsTab visible={shown && ctx.reviewPaneOpen} />
    </div>
  );
}

/** Dockview panel: Actions — the repository's workflow runs, plus the PR's checks. */
export function ActionsPanel() {
  const ctx = useReviewPaneContext();
  const shown = useDockPanelVisible(ctx.reviewSubTab === 'ci');
  return (
    <div className="flex h-full w-full flex-col text-xs">
      {/* The same GitHub notice as Pull Requests and Issues (openspec `unified-tool-workbench`). */}
      <GitHubProjectGate visible={shown && ctx.reviewPaneOpen}>
        <ActionsTab
          projectId={ctx.remoteCheckProjectId ?? ''}
          prNumber={ctx.gitStatus?.prNumber ?? undefined}
          prUrl={ctx.gitStatus?.prUrl ?? undefined}
          currentBranch={ctx.currentBranch}
          visible={shown && ctx.reviewPaneOpen}
          readOnly={ctx.viewerReadOnly}
        />
      </GitHubProjectGate>
    </div>
  );
}

/** Dockview panel: Issues — self-contained. */
export function IssuesPanel() {
  const ctx = useReviewPaneContext();
  const shown = useDockPanelVisible(ctx.reviewSubTab === 'issues');
  return (
    <div className="flex h-full w-full flex-col text-xs">
      <IssuesTab visible={shown && ctx.reviewPaneOpen} />
    </div>
  );
}
