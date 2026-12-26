/**
 * The head of a repository's default branch as its remote has it now: where an
 * automation works (openspec repo-automations D2, automation-workspace D2). It
 * fails instead of using what was fetched before: an old default branch would
 * show as gone what is still there.
 */

import {
  fetchRemote,
  getDefaultBranch,
  getRemoteUrl,
  gitRead,
  type GitIdentityOptions,
} from '@funny/core/git';
import { err, ok, type Result } from 'neverthrow';

export interface DefaultBranchHead {
  branch: string;
  commit: string;
}

const fetching = new Map<string, Promise<boolean>>();

async function fetchNow(projectPath: string, identity?: GitIdentityOptions): Promise<boolean> {
  const attempt = async () => (await fetchRemote(projectPath, identity)).unwrapOr(false);
  // Git refuses to move a ref another fetch (the agent's, the member's) moved
  // meanwhile. A second one finds it moved: nothing else is tried again.
  return (await attempt()) || attempt();
}

/**
 * Fetch the repository. Two fetches of it at once fail each other, and the
 * automations of a project often start at the same minute: they share one.
 */
function fetchShared(projectPath: string, identity?: GitIdentityOptions): Promise<boolean> {
  const key = JSON.stringify([projectPath, identity?.githubToken ?? null]);
  const running = fetching.get(key);
  if (running) return running;
  const fetched = fetchNow(projectPath, identity).finally(() => fetching.delete(key));
  fetching.set(key, fetched);
  return fetched;
}

/** The head, or why it is not known. Without a remote, the local default branch's. */
export async function defaultBranchHead(
  projectPath: string,
  identity?: GitIdentityOptions,
): Promise<Result<DefaultBranchHead, string>> {
  const remote = await getRemoteUrl(projectPath);
  const hasRemote = remote.isOk() && !!remote.value;
  if (hasRemote && !(await fetchShared(projectPath, identity))) {
    return err('the repository could not be fetched');
  }
  const detected = await getDefaultBranch(projectPath);
  const branch = detected.isOk() ? detected.value : null;
  if (!branch) return err('the default branch is not known');
  const ref = hasRemote ? `refs/remotes/origin/${branch}` : `refs/heads/${branch}`;
  const head = await gitRead(['rev-parse', '--verify', `${ref}^{commit}`], {
    cwd: projectPath,
    reject: false,
  });
  if (head.exitCode !== 0) return err(`the default branch ${branch} has no commit here`);
  return ok({ branch, commit: head.stdout.trim() });
}
