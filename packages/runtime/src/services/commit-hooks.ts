/**
 * Which pre-commit commands a commit from funny runs, one by one, before git's
 * own. The commands come from the project's checkout (its Hooks settings), never
 * from the branch being committed: a file on a branch is anyone's text.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { effectivePreCommitHook } from '@funny/core/git';

import { log } from '../lib/logger.js';
import { isAcceptedHookFile, listHooks } from './project-hooks-service.js';

export interface CommitHooks {
  commands: { label: string; command: string }[];
  /** Git's pre-commit would run these same commands: the commit skips it. */
  replacesGitHook: boolean;
}

const NO_HOOKS: CommitHooks = { commands: [], replacesGitHook: false };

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

/** The enabled pre-commit commands for a commit in `cwd`, a checkout of the project at `projectRoot`. */
export async function planCommitHooks(projectRoot: string, cwd: string): Promise<CommitHooks> {
  const enabled = listHooks(projectRoot, 'pre-commit').filter((hook) => hook.enabled);
  if (enabled.length === 0) return NO_HOOKS;
  // The project's checkout can be on someone else's branch too.
  if (!isAcceptedHookFile(projectRoot, 'pre-commit') && !(await gitRunsHusky(projectRoot))) {
    log.warn('.husky/pre-commit not run: git does not use it and it was not saved from funny', {
      namespace: 'git-workflow',
      projectRoot,
    });
    return NO_HOOKS;
  }
  return {
    commands: enabled.map(({ label, command }) => ({ label, command })),
    replacesGitHook:
      sameContent(huskyFile(projectRoot), huskyFile(cwd)) && (await gitRunsHusky(cwd)),
  };
}
