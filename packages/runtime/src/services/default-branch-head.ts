/**
 * The head of a repository's default branch as its remote has it now: where an
 * automation works (openspec repo-automations D2, automation-workspace D2). It
 * fails instead of using what was fetched before: an old default branch would
 * show as gone what is still there.
 */

import {
  fetchRemoteOrFail,
  getDefaultBranch,
  getRemoteUrl,
  gitRead,
  type GitIdentityOptions,
} from '@funny/core/git';
import type { DomainError } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';

export interface DefaultBranchHead {
  branch: string;
  commit: string;
}

type Fetched = Result<void, string>;

const fetching = new Map<string, Promise<Fetched>>();

/** The longest reason kept of git's. */
const MAX_REASON_CHARS = 300;

/** What git said, without the credentials a remote's address may hold. */
function fetchReason(error: DomainError): string {
  const said = ('stderr' in error && error.stderr) || error.message;
  return said
    .replace(/\/\/[^/\s@]+@/g, '//')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_REASON_CHARS);
}

async function fetchNow(projectPath: string, identity?: GitIdentityOptions): Promise<Fetched> {
  const attempt = async (): Promise<Fetched> =>
    (await fetchRemoteOrFail(projectPath, identity)).mapErr(fetchReason);
  // Git refuses to move a ref another fetch (the agent's, the member's) moved
  // meanwhile. A second one finds it moved: nothing else is tried again.
  const first = await attempt();
  return first.isOk() ? first : attempt();
}

/**
 * Fetch the repository. Two fetches of it at once fail each other, and the
 * automations of a project often start at the same minute: they share one.
 */
function fetchShared(projectPath: string, identity?: GitIdentityOptions): Promise<Fetched> {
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
  if (hasRemote) {
    const fetched = await fetchShared(projectPath, identity);
    if (fetched.isErr()) return err(`the repository could not be fetched: ${fetched.error}`);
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
