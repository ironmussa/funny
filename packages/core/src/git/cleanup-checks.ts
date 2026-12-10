/**
 * The checkout checks of the storage cleanup (openspec `storage-cleanup`):
 * what local changes a worktree holds under a protection mode, and whether its
 * branch was merged or holds commits beyond the default branch. Read from git
 * now (no cache): each answer decides whether a worktree is removed, and a git
 * failure is an error, never "nothing to lose".
 */
import { internal, type DomainError } from '@funny/shared/errors';
import type { KeepLocalChangesMode } from '@funny/shared/worktree-cleanup';
import { err, ok, type Result, ResultAsync } from 'neverthrow';

import { gitRead } from './process.js';

/** `git status --porcelain` arguments for a protection mode. */
export function statusArgsFor(mode: KeepLocalChangesMode): string[] {
  switch (mode) {
    case 'edited-tracked':
      return ['status', '--porcelain', '--untracked-files=no'];
    case 'any-local-files':
      return ['status', '--porcelain', '--untracked-files=normal', '--ignored'];
    case 'uncommitted':
      return ['status', '--porcelain', '--untracked-files=normal'];
  }
}

function isNodeModules(line: string): boolean {
  const path = line.slice(3).replace(/^"|"$/g, '').replace(/\\/g, '/');
  return path.split('/').includes('node_modules');
}

/**
 * The status lines the mode protects. Ignored entries (`!!`) count only in
 * `any-local-files`, and never one under node_modules.
 */
export function protectedStatusLines(stdout: string, mode: KeepLocalChangesMode): string[] {
  return stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .filter(
      (line) => !(line.startsWith('!! ') && (mode !== 'any-local-files' || isNodeModules(line))),
    );
}

/** How many local changes of the worktree the mode protects. */
export function protectedLocalChanges(
  worktreePath: string,
  mode: KeepLocalChangesMode,
): ResultAsync<number, DomainError> {
  return ResultAsync.fromPromise(
    (async (): Promise<Result<number, DomainError>> => {
      const status = await gitRead(statusArgsFor(mode), { cwd: worktreePath, reject: false });
      if (status.exitCode !== 0) {
        return err(
          internal(`Could not read the status of ${worktreePath}: ${status.stderr.trim()}`),
        );
      }
      return ok(protectedStatusLines(status.stdout, mode).length);
    })(),
    (error) => internal(String(error)),
  ).andThen((result) => result);
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  const result = await gitRead(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd,
    reject: false,
  });
  return result.exitCode === 0;
}

/** The default branch as a ref to compare with: its remote copy when there is one. */
async function baseRef(cwd: string, defaultBranch: string): Promise<string | null> {
  if (await refExists(cwd, `refs/remotes/origin/${defaultBranch}`))
    return `origin/${defaultBranch}`;
  if (await refExists(cwd, `refs/heads/${defaultBranch}`)) return defaultBranch;
  return null;
}

export interface BranchVsDefault {
  /** Commits on the branch that the default branch does not have. */
  commitsAhead: number;
  /** The branch's tip is in the default branch (a merge or fast-forward). */
  mergedByAncestry: boolean;
}

/** Compares a branch with the default branch, or `null` when either is missing. */
export function compareBranchWithDefault(
  projectPath: string,
  branch: string,
  defaultBranch: string,
): ResultAsync<BranchVsDefault | null, DomainError> {
  return ResultAsync.fromPromise(
    (async (): Promise<Result<BranchVsDefault | null, DomainError>> => {
      if (branch.startsWith('-') || defaultBranch.startsWith('-')) return ok(null);
      const base = await baseRef(projectPath, defaultBranch);
      if (!base || !(await refExists(projectPath, `refs/heads/${branch}`))) return ok(null);
      const count = await gitRead(['rev-list', '--count', `${base}..refs/heads/${branch}`], {
        cwd: projectPath,
        reject: false,
      });
      if (count.exitCode !== 0) {
        return err(internal(`Could not compare ${branch} with ${base}: ${count.stderr.trim()}`));
      }
      const commitsAhead = parseInt(count.stdout.trim(), 10) || 0;
      return ok({ commitsAhead, mergedByAncestry: commitsAhead === 0 });
    })(),
    (error) => internal(String(error)),
  ).andThen((result) => result);
}
