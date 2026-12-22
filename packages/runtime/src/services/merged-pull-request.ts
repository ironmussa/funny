import { gitRead, isCommitInBase } from '@funny/core/git';

import { getPRInfoCached } from './pr-info-cache.js';

/**
 * Whether the commits of a local branch went into the default branch with a
 * merged pull request (a squash or rebase merge leaves no ancestry).
 *
 * The state alone does not answer it: a pull request is found by the name of
 * its head branch, which the author of a fork can also choose, and the branch
 * can have commits from after the merge. So the branch's tip must be the commit
 * that was merged, or one of its ancestors, or be found in the default branch.
 */
export async function isMergedByPullRequest(
  target: { projectPath: string; branch: string; defaultBranch: string },
  ghEnv?: Record<string, string>,
  lookup: typeof getPRInfoCached = getPRInfoCached,
): Promise<boolean> {
  const { projectPath: cwd, branch, defaultBranch } = target;
  const pr = await lookup(cwd, branch, ghEnv);
  const base = defaultBranch.replace(/^origin\//, '');
  if (pr?.prState !== 'MERGED' || !pr.headSha || pr.baseBranch !== base) return false;
  const read = (args: string[]) => gitRead(args, { cwd, reject: false });
  const tip = await read(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  const sha = tip.stdout.trim();
  if (tip.exitCode !== 0 || !sha) return false;
  if (sha === pr.headSha) return true;
  // Fails, as it should, when the merged commit is not in this repository.
  const merged = await read(['merge-base', '--is-ancestor', sha, pr.headSha]);
  return merged.exitCode === 0 || (await isCommitInBase(cwd, sha, defaultBranch));
}
