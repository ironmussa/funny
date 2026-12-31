export {
  execute,
  executeSync,
  executeWithLogging,
  executeResult,
  executeShell,
  gitRead,
  gitWrite,
  gitNetwork,
  getGitWriteGeneration,
  forgetGitWriteGeneration,
  LARGE_OUTPUT_BYTES,
  SHELL,
  ProcessExecutionError,
  type ProcessResult,
  type ProcessOptions,
} from './process.js';

export {
  validatePath,
  validatePathSync,
  pathExists,
  sanitizePath,
  resolveRepoRelativePath,
  isContainedPath,
  validateProjectPathLexical,
  validateProjectRootContainment,
  validateProjectRootPath,
} from './path-validation.js';

export { evidenceGit } from './evidence-git.js';
export { appendGitConfigEnv } from './git-config-env.js';
export { cleanUpRepository, gitCommonDir, type RepositoryCleanup } from './maintenance.js';

export { isSafeGitRefArg } from './ref-guard.js';

export {
  checkBranchConflicts,
  parseGitVersion,
  type BranchConflictPair,
  type BranchConflictReport,
} from './branch-conflicts.js';

export {
  cachedNativeRepositoryCount,
  getNativeGit,
  getNativeGitStatus,
  nativeCheckoutFilesMonitorCount,
  nativeRepositoryMonitorCount,
  releaseIdleNativeRepositories,
  type NativeGitStatus,
} from './native.js';
export {
  watchCheckoutFiles,
  watchCheckoutFilesAsync,
  type CheckoutFilesWatch,
} from './checkout-files-monitor.js';
export {
  watchRepository,
  watchRepositoryAsync,
  type RepositoryChange,
  type RepositoryWatch,
} from './repository-monitor.js';
export { movedBranches } from './moved-branches.js';
export { reuseCommittedSummaries, type BranchPair } from './committed-summary-cache.js';
export { baseBranchRefs, getGraphRefsFingerprint, getRefFingerprint } from './ref-fingerprint.js';

export { toDomainError } from './errors.js';

export {
  git,
  gitOptional,
  gitSync,
  gitSafeSync,
  isGitRepo,
  isGitRepoSync,
  isGitRepoRoot,
  isGitRepoRootSync,
  gitRemote,
  type GitIdentityOptions,
} from './base.js';

export {
  getCurrentBranch,
  listBranches,
  listBranchesDetailed,
  fetchRemote,
  fetchRemoteOrFail,
  getDefaultBranch,
  getRemoteUrl,
  extractRepoName,
  initRepo,
  type BranchInfo,
} from './branch.js';

export {
  stageFiles,
  unstageFiles,
  stagePatch,
  revertFiles,
  addToGitignore,
  resolveFileConflict,
} from './stage.js';

export { commit, runHookCommand } from './commit.js';
export { resolveInCheckout } from './checkout-path.js';
export { effectivePreCommitHook } from './git-hooks.js';

export { push, pushBranch, pull, createPR, mergeBranch, setOrigin, listRemotes } from './remote.js';
export {
  branchRemovalFacts,
  checkoutOfBranch,
  deleteRemoteBranch,
  type BranchRemovalFacts,
} from './branch-removal.js';
export type { PullStrategy } from './remote.js';

export {
  getDiff,
  getDiffSummary,
  getIgnoredFileStats,
  getExternalRepoFileStats,
  getSingleFileDiff,
  getFullContextFileDiff,
} from './diff.js';

export { getBlame } from './blame.js';
export type { BlameHunk, BlameResult } from './blame.js';

export { getCheckoutScan, invalidateCheckout } from './checkout-state.js';

export {
  getStatusSummary,
  getCommittedBranchSummary,
  deriveGitSyncState,
  type GitStatusSummary,
  type StatusSummaryOptions,
} from './status.js';

export {
  getLog,
  getGraphLog,
  getGraphAuthors,
  isSafeRemoteName,
  type GitGraphAuthor,
  type GraphRefSelection,
  listBranchRefs,
  getRebaseReflogEvents,
  getCommitBody,
  getCommitFiles,
  getFileHistory,
  getCommitFileDiff,
  getUnpushedHashes,
  getUnpulledHashes,
  type GitLogEntry,
  type GitGraphLogEntry,
  type BranchRefTip,
  type GitRebaseCommitPair,
  type GitRebaseReflogEvent,
  type GitRebaseReflogStep,
  type GraphRef,
  type GraphRefKind,
  type CommitFileEntry,
  type FileHistoryEntry,
} from './log.js';

export {
  getBranchUncommittedStats,
  resolveBranchWorktreePath,
  type BranchUncommittedStats,
} from './branch-uncommitted-stats.js';

export {
  isFocusBranchName,
  resolveGraphFocus,
  type GraphFocus,
  type GraphFocusRequest,
} from './graph-focus.js';

export { isAncestor } from './ancestry.js';

export {
  stash,
  stashFiles,
  stashPop,
  stashDrop,
  stashList,
  stashShow,
  stashFileDiff,
  resetSoft,
  type StashEntry,
} from './stash.js';

export {
  createWorktree,
  findWorktreeForBranch,
  isRegisteredWorktreePath,
  listWorktrees,
  removeWorktree,
  removeBranch,
  getWorktreeBase,
  getWorktreeBasePath,
  getWorktreeBasePaths,
  configuredWorktreeRoot,
  WORKTREE_ROOT_ENV,
  getLastGitActivity,
  previewWorktree,
  pruneOrphanWorktrees,
  pruneWorktreeRecords,
  listOrphanWorktrees,
  pruneStaleWorktreeSafeDirectories,
  checkWorktreePathInProject,
  worktreeUnsavedWork,
  WORKTREE_DIR_NAME,
  type WorktreeInfo,
  type WorktreeUnsavedWork,
  type WorktreePreview,
} from './worktree.js';
export { removeTree } from './remove-tree.js';

export {
  forgetThreadHead,
  isCommitInBase,
  readThreadWorktreeFacts,
  recordThreadHead,
  recreateBranch,
  threadHeadRef,
  worktreeCheckoutExists,
  THREAD_HEAD_REF_PREFIX,
  type ThreadWorktreeFacts,
  type ThreadWorktreeTarget,
} from './thread-worktree-facts.js';

export {
  compareBranchWithDefault,
  protectedLocalChanges,
  protectedStatusLines,
  type BranchVsDefault,
} from './cleanup-checks.js';

export { getWeaveStatus, ensureWeaveConfigured, factoryGitConfigEnv } from './weave.js';

export {
  getPRInfo,
  getPRDiff,
  postPRReview,
  getPRForBranch,
  lookupPRForBranch,
  lookupPRsForBranches,
  listRepoPRs,
  type RepoPRListing,
  createPullRequest,
  type CreatePullRequestOptions,
  type CreatedPullRequest,
  type PRInfo,
  type ReviewEvent,
  type BranchPRInfo,
  listGitHubOrgs,
  publishRepo,
  type PublishRepoOptions,
} from './github.js';

export { cloneAuthEnv, cloneRepository, type CloneOptions } from './clone.js';

export {
  createTempWorktree,
  removeTempWorktree,
  copyFilesFromCommit,
  changedFilesBetween,
  mergeBase,
  sweepTempWorktrees,
  TEMP_WORKTREE_PREFIX,
} from './temp-worktree.js';

export {
  lookupPRsForBranchesWithToken,
  listRepoPRsWithToken,
  type GithubRepoTarget,
} from './github-pr-api.js';
