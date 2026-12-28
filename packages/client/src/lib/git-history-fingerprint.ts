import type { GitStatusInfo } from '@funny/shared';

import type { ProjectGitStatus } from '@/data/git/entries';

const CLEAN = 'clean';
const DIRTY = 'dirty';

/**
 * Reduce a git status to the fields that move when the commit HISTORY moves,
 * so the History / Graph tabs reload on commits, pushes, pulls and fetches but
 * not on every file edit:
 *
 * - ahead / behind counts and upstream presence → commit, push, pull, fetch,
 *   branch switch.
 * - merged-into-base → merges landing on the base branch.
 * - whether the tree is clean → a commit (including `--amend`, whose counts
 *   don't change) empties the working tree. Never the file or line numbers, and
 *   a clean tree turning dirty is no change either (`gitHistoryMoved`), so agent
 *   edits stay silent.
 *
 * Returns `null` while the status is unknown.
 */
export function gitHistoryFingerprint(
  status: GitStatusInfo | ProjectGitStatus | undefined,
): string | null {
  if (!status) return null;
  const clean = (status.dirtyFileCount ?? 0) === 0;
  return [
    status.unpushedCommitCount,
    status.unpulledCommitCount,
    status.hasRemoteBranch ? 1 : 0,
    status.isMergedIntoBase ? 1 : 0,
    clean ? CLEAN : DIRTY,
  ].join(':');
}

/** Whether the history may differ between two fingerprints: not when files were only edited. */
export function gitHistoryMoved(before: string, after: string): boolean {
  if (before === after) return false;
  const onlyEdited =
    before.endsWith(CLEAN) && after === `${before.slice(0, -CLEAN.length)}${DIRTY}`;
  return !onlyEdited;
}
