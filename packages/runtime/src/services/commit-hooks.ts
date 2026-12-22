/**
 * Which pre-commit commands a commit from funny runs, one by one, before git's
 * own. The commands come from the project's checkout (its Hooks settings), never
 * from the branch being committed: a file on a branch is anyone's text.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { effectivePreCommitHook } from '@funny/core/git';

import { log } from '../lib/logger.js';
import { hookFileVersion, isAcceptedHookFile, listHooks } from './project-hooks-service.js';

export interface CommitHooks {
  commands: { label: string; command: string }[];
  /** Git's pre-commit would run these same commands: the commit skips it. */
  replacesGitHook: boolean;
  /** The project has commands that did not run: the user has not accepted their file. */
  needsReview: boolean;
}

const NO_HOOKS: CommitHooks = { commands: [], replacesGitHook: false, needsReview: false };

const huskyFile = (dir: string) => join(dir, '.husky', 'pre-commit');

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** Whether git's pre-commit of `dir` is its `.husky/pre-commit`, directly or through husky's shim. */
async function gitRunsHusky(dir: string): Promise<boolean> {
  const hook = await effectivePreCommitHook(dir);
  if (!hook) return false;
  return samePath(hook, huskyFile(dir)) || samePath(hook, join(dir, '.husky', '_', 'pre-commit'));
}

function sameContent(a: string, b: string): boolean {
  try {
    return readFileSync(a, 'utf8') === readFileSync(b, 'utf8');
  } catch {
    return false;
  }
}

/**
 * The version of the project's `.husky/pre-commit` that waits for the user's
 * review before funny runs it; null when it is run, or there is none.
 */
export async function hookFileToReview(projectRoot: string): Promise<string | null> {
  if (isAcceptedHookFile(projectRoot, 'pre-commit') || (await gitRunsHusky(projectRoot))) {
    return null;
  }
  return hookFileVersion(projectRoot, 'pre-commit');
}

/** The enabled pre-commit commands for a commit in `cwd`, a checkout of the project at `projectRoot`. */
export async function planCommitHooks(projectRoot: string, cwd: string): Promise<CommitHooks> {
  const enabled = listHooks(projectRoot, 'pre-commit').filter((hook) => hook.enabled);
  if (enabled.length === 0) return NO_HOOKS;
  // The project's checkout can be on someone else's branch too.
  if (await hookFileToReview(projectRoot)) {
    log.warn('.husky/pre-commit not run: git does not use it and it was not saved from funny', {
      namespace: 'git-workflow',
      projectRoot,
    });
    return { ...NO_HOOKS, needsReview: true };
  }
  const sameAsBranch = sameContent(huskyFile(projectRoot), huskyFile(cwd));
  const gitRunsBranchs = await gitRunsHusky(cwd);
  // Git runs the branch's own version. The project's one runs beside it only
  // when the user saved it from funny, for every thread.
  if (gitRunsBranchs && !sameAsBranch && !isAcceptedHookFile(projectRoot, 'pre-commit')) {
    return NO_HOOKS;
  }
  return {
    commands: enabled.map(({ label, command }) => ({ label, command })),
    replacesGitHook: sameAsBranch && gitRunsBranchs,
    needsReview: false,
  };
}
