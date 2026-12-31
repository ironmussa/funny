/**
 * Branch management: listing, detection, remote URL, init.
 */

import { resolve } from 'path';

import type { DomainError } from '@funny/shared/errors';
import { processError, internal } from '@funny/shared/errors';
import { err, ok, ResultAsync } from 'neverthrow';

import { git, gitOptional, type GitIdentityOptions, gitRemote } from './base.js';
import { getNativeGit } from './native.js';
import { gitNetwork, gitRead } from './process.js';

/**
 * Get the current branch name.
 */
export function getCurrentBranch(cwd: string): ResultAsync<string, DomainError> {
  const native = getNativeGit();
  if (native) {
    return ResultAsync.fromPromise(
      native.getCurrentBranch(cwd).then(async (b) => {
        if (b) return b;
        // Fallback for repos with no commits: native module may return null
        const symRef = await gitRead(['symbolic-ref', '--short', 'HEAD'], { cwd, reject: false });
        return symRef.exitCode === 0 ? symRef.stdout.trim() : '';
      }),
      (error) => processError(String(error), 1, ''),
    );
  }
  // CLI fallback
  return ResultAsync.fromPromise(
    gitRead(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, reject: false }).then(async (r) => {
      if (r.exitCode === 0) return r.stdout.trim();
      // Fallback for repos with no commits: symbolic-ref still works
      const symRef = await gitRead(['symbolic-ref', '--short', 'HEAD'], { cwd, reject: false });
      return symRef.exitCode === 0 ? symRef.stdout.trim() : '';
    }),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * List all branches in the repository.
 * Falls back to remote branches if no local branches exist.
 */
export function listBranches(cwd: string): ResultAsync<string[], DomainError> {
  const native = getNativeGit();
  if (native) {
    return ResultAsync.fromPromise(native.listBranches(cwd), (error) =>
      processError(String(error), 1, ''),
    );
  }
  // CLI fallback
  return ResultAsync.fromPromise(
    (async () => {
      const seen = new Set<string>();
      const branches: string[] = [];

      // Local branches first
      const localOutput = await gitOptional(['branch', '--format=%(refname:short)'], cwd);
      if (localOutput) {
        for (const b of localOutput
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)) {
          seen.add(b);
          branches.push(b);
        }
      }

      // Always include remote branches that don't exist locally
      const remoteOutput = await gitOptional(['branch', '-r', '--format=%(refname:short)'], cwd);
      if (remoteOutput) {
        for (const raw of remoteOutput
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)) {
          if (!raw.startsWith('origin/')) continue;
          const name = raw.slice('origin/'.length);
          if (name && !name.includes('HEAD') && !seen.has(name)) {
            seen.add(name);
            branches.push(name);
          }
        }
      }

      if (branches.length > 0)
        return branches.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

      // Fall back to symbolic-ref for empty repos (no commits yet)
      const symbolicBranch = await gitOptional(['symbolic-ref', '--short', 'HEAD'], cwd);
      if (symbolicBranch) return [symbolicBranch];

      return [];
    })(),
    (error) => internal(String(error)),
  );
}

export interface BranchInfo {
  name: string;
  isLocal: boolean;
  isRemote: boolean;
}

/**
 * List branches with metadata about whether each exists locally and/or on origin.
 */
export function listBranchesDetailed(cwd: string): ResultAsync<BranchInfo[], DomainError> {
  const native = getNativeGit();
  if (native) {
    return ResultAsync.fromPromise(
      native.listBranchesDetailed(cwd).then(async (branches) => {
        if (branches.length > 0) return branches;
        // Fall back to symbolic-ref for empty repos
        const symbolicBranch = await gitOptional(['symbolic-ref', '--short', 'HEAD'], cwd);
        if (symbolicBranch) return [{ name: symbolicBranch, isLocal: true, isRemote: false }];
        return [];
      }),
      (error) => internal(String(error)),
    );
  }
  return ResultAsync.fromPromise(
    (async () => {
      const localSet = new Set<string>();
      const remoteSet = new Set<string>();

      // Collect local branch names
      const localOutput = await gitOptional(['branch', '--format=%(refname:short)'], cwd);
      if (localOutput) {
        for (const b of localOutput
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)) {
          localSet.add(b);
        }
      }

      // Collect remote branch names (strip origin/ prefix)
      const remoteOutput = await gitOptional(['branch', '-r', '--format=%(refname:short)'], cwd);
      if (remoteOutput) {
        for (const raw of remoteOutput
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)) {
          if (raw.includes('HEAD')) continue;
          if (!raw.startsWith('origin/')) continue;
          const name = raw.slice('origin/'.length);
          if (name) {
            remoteSet.add(name);
          }
        }
      }

      // Merge into unified list
      const allNames = new Set([...localSet, ...remoteSet]);
      const branches: BranchInfo[] = [];
      for (const name of allNames) {
        branches.push({
          name,
          isLocal: localSet.has(name),
          isRemote: remoteSet.has(name),
        });
      }

      if (branches.length > 0)
        return branches.sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
        );

      // Fall back to symbolic-ref for empty repos (no commits yet)
      const symbolicBranch = await gitOptional(['symbolic-ref', '--short', 'HEAD'], cwd);
      if (symbolicBranch) return [{ name: symbolicBranch, isLocal: true, isRemote: false }];

      return [];
    })(),
    (error) => internal(String(error)),
  );
}

/**
 * Fetch the remote, failing with what git said when it could not.
 */
export function fetchRemoteOrFail(
  cwd: string,
  identity?: GitIdentityOptions,
): ResultAsync<void, DomainError> {
  if (identity?.githubToken) {
    return gitRemote(['fetch', '--prune', '--quiet'], cwd, identity).map(() => undefined);
  }
  return ResultAsync.fromPromise(
    // `fetch --quiet` prints nothing, so judge success by the exit code
    // (gitOptional would read empty output as a failure).
    gitNetwork(['fetch', '--prune', '--quiet'], {
      cwd,
      reject: false,
      env: { GIT_TERMINAL_PROMPT: '0' },
      timeout: 120_000,
    }),
    (error) => internal(String(error)),
  ).andThen(({ exitCode, stderr }) =>
    exitCode === 0 ? ok(undefined) : err(processError('git fetch failed', exitCode, stderr)),
  );
}

/**
 * Fetch remote refs so branch listings are up-to-date.
 * Non-blocking: returns ok(true) on success, ok(false) if fetch fails (e.g. no remote).
 * When called without identity, falls back to unauthenticated fetch (public repos only).
 */
export function fetchRemote(
  cwd: string,
  identity?: GitIdentityOptions,
): ResultAsync<boolean, DomainError> {
  return fetchRemoteOrFail(cwd, identity)
    .map(() => true)
    .orElse((error) =>
      // Without a token, git's refusal is an answer: many remotes need one.
      !identity?.githubToken && error.type === 'PROCESS_ERROR' ? ok(false) : err(error),
    );
}

/**
 * Detect the default branch of the repository.
 */
export function getDefaultBranch(cwd: string): ResultAsync<string | null, DomainError> {
  const native = getNativeGit();
  if (native) {
    return ResultAsync.fromPromise(native.getDefaultBranch(cwd), (error) =>
      processError(String(error), 1, ''),
    );
  }
  return ResultAsync.fromPromise(
    (async () => {
      const remoteHead = await gitOptional(
        ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
        cwd,
      );
      if (remoteHead) {
        return remoteHead.replace(/^origin\//, '');
      }

      const branchesResult = await listBranches(cwd);
      if (branchesResult.isErr()) return null;
      const branches = branchesResult.value;
      if (branches.includes('main')) return 'main';
      if (branches.includes('master')) return 'master';
      if (branches.includes('develop')) return 'develop';

      return branches.length > 0 ? branches[0] : null;
    })(),
    (error) => internal(String(error)),
  );
}

/**
 * Get the remote URL for origin
 */
const REMOTE_URL_CACHE_TTL_MS = 5 * 60_000;
const remoteUrlCache = new Map<string, { value: string | null; expiresAt: number }>();
const remoteUrlInFlight = new Map<string, Promise<string | null>>();

/** Drop cached `origin` remote URL for `cwd` (or all checkouts when omitted). */
export function invalidateRemoteUrlCache(cwd?: string): void {
  if (cwd === undefined) {
    remoteUrlCache.clear();
    remoteUrlInFlight.clear();
    return;
  }
  const key = resolve(cwd);
  remoteUrlCache.delete(key);
  remoteUrlInFlight.delete(key);
}

/**
 * Get the origin remote URL (cached per checkout for 5 min; invalidated on `setOrigin`).
 */
export function getRemoteUrl(cwd: string): ResultAsync<string | null, DomainError> {
  const key = resolve(cwd);
  const now = Date.now();
  const cached = remoteUrlCache.get(key);
  if (cached && cached.expiresAt > now) {
    return ResultAsync.fromSafePromise(Promise.resolve(cached.value));
  }
  const inFlight = remoteUrlInFlight.get(key);
  if (inFlight) {
    return ResultAsync.fromPromise(inFlight, (error) => processError(String(error), 1, ''));
  }

  const native = getNativeGit();
  const run = (
    native ? native.getRemoteUrl(cwd) : gitOptional(['remote', 'get-url', 'origin'], cwd)
  )
    .then((value) => {
      remoteUrlCache.set(key, { value, expiresAt: Date.now() + REMOTE_URL_CACHE_TTL_MS });
      return value;
    })
    .finally(() => {
      if (remoteUrlInFlight.get(key) === run) remoteUrlInFlight.delete(key);
    });
  remoteUrlInFlight.set(key, run);
  return ResultAsync.fromPromise(run, (error) =>
    native ? processError(String(error), 1, '') : internal(String(error)),
  );
}

/**
 * Extract repository name from remote URL
 */
export function extractRepoName(remoteUrl: string): string {
  return (
    remoteUrl
      .replace(/\.git$/, '')
      .split(/[/:]/)
      .pop() || ''
  );
}

/**
 * Initialize a new git repository
 */
export function initRepo(cwd: string): ResultAsync<void, DomainError> {
  return git(['init'], cwd).map(() => undefined);
}
