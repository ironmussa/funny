/**
 * Materialize a project's repository inside a sandbox runner (change
 * thread-sandboxes). The checkout lives at the project's canonical path, so the
 * thread's cwd resolution, worktree creation and path-scope authorization work
 * exactly as on any other runner. A fresh clone then runs the project's
 * `.funny.json` `postCreate` (funny's `bun install`), so the agent starts with
 * its dependencies installed; the runner template's Bun cache makes it fast.
 */

import { existsSync, readdirSync } from 'fs';
import { dirname, isAbsolute, join, normalize } from 'path';

import { cloneAuthEnv, executeShell, gitRead, gitWrite } from '@funny/core/git';
import { postCreateCommands, readProjectConfig } from '@funny/core/ports';
import { badRequest, conflict, processError, type DomainError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../lib/logger.js';
import { redactGithubToken } from '../utils/github-clone-url.js';
import { restoreSandboxBackup, type RestoredBackup } from './sandbox-backup-git.js';

/** Generous: a first `bun install` may build native modules. */
const POST_CREATE_TIMEOUT_MS = 5 * 60_000;
/** A clone of a large repository outlives gitWrite's 30 s default. */
const CLONE_TIMEOUT_MS = 10 * 60_000;

const REPO_URL = /^(https:\/\/[^\s@]+|git@[^\s:]+:[^\s]+)$/;

/** A plain branch name: never an option, a revision expression or a path escape. */
const BRANCH_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/;

export interface SandboxCheckoutInput {
  /** Must be the project's canonical path (checked by the route). */
  path: string;
  repoUrl: string;
  /** Per-operation GitHub token for private repositories, or null. */
  token: string | null;
  /**
   * Branch to check out (the thread's base branch). When the remote does not
   * have it (e.g. never pushed), the clone keeps the remote's default branch.
   */
  branch?: string;
  /**
   * The thread whose copied work to put back: this sandbox replaces one that
   * was lost (`sandbox-backup-git.ts`). A copy that cannot be read fails the
   * checkout, so the agent never works, and is never copied, over it.
   */
  restoreThreadId?: string;
}

export interface SandboxCheckout {
  path: string;
  cloned: boolean;
  /** The branch the checkout is on, or null when it cannot be read (detached HEAD). */
  branch: string | null;
  /** What came back of the lost sandbox's work, when `restoreThreadId` was given. */
  restored?: RestoredBackup;
}

/** git's message when `clone --branch` names a branch the remote does not have. */
function isMissingRemoteBranch(stderr: string): boolean {
  return /Remote branch .+ not found in upstream/i.test(stderr);
}

/** `git clone`, on `branch` when the remote has it, else on its default branch. */
async function cloneRepository(
  url: string,
  path: string,
  branch: string | undefined,
  token: string | null,
) {
  const cwd = dirname(path);
  // The token goes in git's environment, never in the URL (argv, .git/config).
  const env = cloneAuthEnv(url, token);
  if (branch) {
    const result = await gitWrite(['clone', '--quiet', '--branch', branch, url, path], {
      cwd,
      env,
      timeout: CLONE_TIMEOUT_MS,
      reject: false,
    });
    if (result.exitCode === 0 || !isMissingRemoteBranch(result.stderr)) return result;
    log.info('Sandbox branch is not on the remote; cloning its default branch', {
      namespace: 'thread-sandboxes',
      branch,
    });
  }
  return gitWrite(['clone', '--quiet', url, path], {
    cwd,
    env,
    timeout: CLONE_TIMEOUT_MS,
    reject: false,
  });
}

/** The checkout's current branch, or null. */
async function currentBranch(path: string): Promise<string | null> {
  const result = await gitRead(['-C', path, 'symbolic-ref', '--quiet', '--short', 'HEAD'], {
    reject: false,
  });
  const branch = result.stdout.trim();
  return result.exitCode === 0 && branch ? branch : null;
}

/** Clone once; an existing checkout is reused as-is (idempotent). */
export function checkoutProjectIntoSandbox(
  input: SandboxCheckoutInput,
): ResultAsync<SandboxCheckout, DomainError> {
  const path = normalize(input.path);
  if (!isAbsolute(path) || input.path.includes('..')) {
    return errAsync(badRequest('Checkout path must be absolute'));
  }
  if (!REPO_URL.test(input.repoUrl)) return errAsync(badRequest('Invalid repository URL'));
  if (input.branch !== undefined && !BRANCH_NAME.test(input.branch)) {
    return errAsync(badRequest('Invalid branch name'));
  }
  const restore = (): ResultAsync<RestoredBackup | undefined, DomainError> =>
    input.restoreThreadId
      ? restoreSandboxBackup({
          threadId: input.restoreThreadId,
          cwd: path,
          remote: { url: input.repoUrl, env: cloneAuthEnv(input.repoUrl, input.token) },
        })
      : okAsync(undefined);
  const checkedOut = (cloned: boolean, restored: RestoredBackup | undefined) =>
    ResultAsync.fromSafePromise(currentBranch(path)).map((branch): SandboxCheckout =>
      restored ? { path, cloned, branch, restored } : { path, cloned, branch },
    );
  if (existsSync(join(path, '.git'))) {
    return restore().andThen((restored) => checkedOut(false, restored));
  }
  if (existsSync(path) && readdirSync(path).length > 0) {
    return errAsync(conflict(`${path} exists and is not a git checkout`));
  }

  const clone = ResultAsync.fromPromise(
    cloneRepository(input.repoUrl, path, input.branch, input.token),
    (error) => processError(redactGithubToken(String(error)), 1),
  ).andThen((result) =>
    result.exitCode === 0
      ? okAsync(undefined)
      : errAsync(
          processError(
            `Clone failed: ${redactGithubToken(result.stderr)}`,
            result.exitCode,
            redactGithubToken(result.stderr),
          ),
        ),
  );

  // The copied work first: its dependencies are the ones to install.
  return clone
    .andThen(restore)
    .andThen((restored) =>
      ResultAsync.fromSafePromise(runSandboxPostCreate(path)).andThen(() =>
        checkedOut(true, restored),
      ),
    );
}

/**
 * Run the checkout's `postCreate` commands in order. Best effort, like worktree
 * setup: a failed command is logged and returned, never fails the checkout.
 */
export async function runSandboxPostCreate(path: string): Promise<string[]> {
  const errors: string[] = [];
  // A sandbox is its own machine: no runner queue (worktree-setup-queue, D4).
  for (const { cmd } of postCreateCommands(readProjectConfig(path))) {
    try {
      await executeShell(cmd, { cwd: path, timeout: POST_CREATE_TIMEOUT_MS });
    } catch (error) {
      errors.push(`"${cmd}": ${String(error)}`);
      log.warn('Sandbox postCreate command failed', {
        namespace: 'thread-sandboxes',
        cmd,
        error: String(error),
      });
    }
  }
  return errors;
}
