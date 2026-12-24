import type { GitStatusInfo } from '@funny/shared';

/** Which of a git status's stats have something to show in a git chip (`GitStatsChip`). */
export function visibleGitStats(gitStatus: GitStatusInfo) {
  return {
    pr: !!gitStatus.prNumber,
    dirty: gitStatus.dirtyFileCount > 0,
    unpushed: gitStatus.state !== 'clean' && gitStatus.unpushedCommitCount > 0,
  };
}
