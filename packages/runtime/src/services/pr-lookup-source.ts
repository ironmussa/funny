/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Where a project's PR questions are asked (`pr-info-cache.ts` is the only
 * caller). A project whose repository is on github.com and that has a token
 * is asked through the GitHub gateway (`@funny/core/github-api`): no `gh`
 * process, no wait in the process pool, and the token's rate limit shared with
 * every other GitHub call of the runner. Any other project (GitHub Enterprise,
 * no token at all) is asked with `gh`, as before.
 *
 * The repository is the one `gh` would pick in the checkout: the remote marked
 * with `gh repo set-default`, else `upstream`, `github`, `origin`, in that
 * order. The token is the caller's (`GH_TOKEN`), else gh's own login.
 */

import {
  execute,
  gitRead,
  listRepoPRs as listRepoPRsWithGh,
  listRepoPRsWithToken,
  lookupPRForBranch as lookupPRForBranchWithGh,
  lookupPRsForBranches as lookupPRsForBranchesWithGh,
  lookupPRsForBranchesWithToken,
  type BranchPRInfo,
  type GithubRepoTarget,
  type RepoPRListing,
} from '@funny/core/git';
import type { DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { parseGithubOwnerRepo } from '../lib/github-remote.js';
import { metric } from '../lib/telemetry.js';

type GhEnv = Record<string, string> | undefined;

/** The order `gh` tries a checkout's remotes in. */
const REMOTE_ORDER = ['upstream', 'github', 'origin'];
/** How long gh's own login token is reused before `gh auth token` runs again. */
const CLI_TOKEN_TTL_MS = 60_000;

interface Remote {
  name: string;
  url?: string;
  /** `base` for the remote `gh repo set-default` chose, or another `owner/repo`. */
  resolved?: string;
}

/** The remotes in `git config --get-regexp '^remote\..*\.(url|gh-resolved)$'` output. */
function remotesOf(config: string): Remote[] {
  const remotes = new Map<string, Remote>();
  for (const line of config.split('\n')) {
    const match = /^remote\.(.+)\.(url|gh-resolved)\s+(.+)$/.exec(line.trim());
    if (!match) continue;
    const [, name = '', field, value = ''] = match;
    const remote = remotes.get(name) ?? { name };
    if (field === 'url') remote.url = value;
    else remote.resolved = value;
    remotes.set(name, remote);
  }
  return [...remotes.values()];
}

/** The remote `gh` tries first: by its order of names, else the first one configured. */
function preferredRemote(remotes: Remote[]): Remote | undefined {
  for (const name of REMOTE_ORDER) {
    const remote = remotes.find((candidate) => candidate.name === name);
    if (remote) return remote;
  }
  return remotes[0];
}

/**
 * The github.com repository `gh` would ask about in a checkout with this git
 * config, or null when it is not on github.com.
 */
export function githubRepoOfRemotes(config: string): { owner: string; repo: string } | null {
  const remotes = remotesOf(config);
  const chosen = remotes.find((remote) => remote.resolved);
  if (chosen?.resolved && chosen.resolved !== 'base') {
    const [owner, repo] = chosen.resolved.split('/');
    // The default repository is named without a host: the remote's host says where it is.
    const onGithub = chosen.url ? parseGithubOwnerRepo(chosen.url) !== null : false;
    return owner && repo && onGithub ? { owner, repo } : null;
  }
  const remote = chosen ?? preferredRemote(remotes);
  return remote?.url ? parseGithubOwnerRepo(remote.url) : null;
}

let cliToken: { at: number; token: Promise<string | null> } | undefined;

/** gh's own login token (`gh auth token`), asked at most once a minute. */
function ghLoginToken(): Promise<string | null> {
  if (cliToken && Date.now() - cliToken.at < CLI_TOKEN_TTL_MS) return cliToken.token;
  const token = execute('gh', ['auth', 'token'], { timeout: 5_000, reject: false, skipPool: true })
    .then((result) => (result.exitCode === 0 ? result.stdout.trim() || null : null))
    .catch(() => null);
  cliToken = { at: Date.now(), token };
  return token;
}

/** The repository and token to ask the API with, or null to ask with `gh`. */
async function apiTargetOf(projectPath: string, ghEnv: GhEnv): Promise<GithubRepoTarget | null> {
  const config = await gitRead(
    ['config', '--get-regexp', String.raw`^remote\..*\.(url|gh-resolved)$`],
    {
      cwd: projectPath,
      reject: false,
    },
  ).catch(() => null);
  const repo = config?.exitCode === 0 ? githubRepoOfRemotes(config.stdout) : null;
  if (!repo) return null;
  const token = ghEnv?.GH_TOKEN || (await ghLoginToken());
  return token ? { ...repo, token } : null;
}

/** Ask through the API when the project has a target for it, else with `gh`. */
function ask<T>(
  projectPath: string,
  ghEnv: GhEnv,
  withApi: (target: GithubRepoTarget) => ResultAsync<T, DomainError>,
  withGh: () => ResultAsync<T, DomainError>,
): ResultAsync<T, DomainError> {
  return ResultAsync.fromSafePromise(apiTargetOf(projectPath, ghEnv)).andThen((target) => {
    metric('github.pr_lookup.asked', 1, {
      unit: '{call}',
      attributes: { transport: target ? 'api' : 'gh' },
    });
    return target ? withApi(target) : withGh();
  });
}

/** The PR whose head is `branch`, `null` when there is none, or why it could not be asked. */
export function lookupPRForBranch(
  projectPath: string,
  branch: string,
  ghEnv?: Record<string, string>,
): ResultAsync<BranchPRInfo | null, DomainError> {
  return ask(
    projectPath,
    ghEnv,
    (target) =>
      lookupPRsForBranchesWithToken(target, [branch]).map((answers) => answers.get(branch) ?? null),
    () => lookupPRForBranchWithGh(projectPath, branch, ghEnv),
  );
}

/**
 * The PR of each branch in one call. `onStart` is called when the question
 * goes out: at once through the API, after the wait for the process pool with `gh`.
 */
export function lookupPRsForBranches(
  projectPath: string,
  branches: readonly string[],
  ghEnv?: Record<string, string>,
  onStart?: () => void,
): ResultAsync<Map<string, BranchPRInfo | null>, DomainError> {
  return ask(
    projectPath,
    ghEnv,
    (target) => {
      onStart?.();
      return lookupPRsForBranchesWithToken(target, branches);
    },
    () => lookupPRsForBranchesWithGh(projectPath, branches, ghEnv, onStart),
  );
}

/** Every PR of the project's repository, newest first. */
export function listRepoPRs(
  projectPath: string,
  ghEnv?: Record<string, string>,
): ResultAsync<RepoPRListing, DomainError> {
  return ask(
    projectPath,
    ghEnv,
    (target) => listRepoPRsWithToken(target),
    () => listRepoPRsWithGh(projectPath, ghEnv),
  );
}

/** Test-only: forget gh's login token. */
export function resetPRLookupSourceForTests(): void {
  cliToken = undefined;
}
