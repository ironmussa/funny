/** The hooks git itself would run for a checkout. */

import { accessSync, constants, readdirSync, statSync } from 'fs';
import { join, resolve } from 'path';

import { gitRead } from './process.js';

/** Git runs a hook only when it is an executable file. */
function isRunnable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The folder git takes the hooks of `cwd` from: `core.hooksPath`, else the repository's own. */
export async function effectiveHooksDir(cwd: string): Promise<string | null> {
  const result = await gitRead(['rev-parse', '--git-path', 'hooks'], { cwd, reject: false });
  const dir = result.stdout.trim();
  return result.exitCode === 0 && dir ? resolve(cwd, dir) : null;
}

/** The names of the hooks git would run from `dir`. */
export function runnableHooks(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => !name.includes('.') && isRunnable(join(dir, name)));
  } catch {
    return [];
  }
}

/** The pre-commit hook `git commit` would run in `cwd`, or null. */
export async function effectivePreCommitHook(cwd: string): Promise<string | null> {
  const dir = await effectiveHooksDir(cwd);
  const hook = dir ? join(dir, 'pre-commit') : null;
  return hook && isRunnable(hook) ? hook : null;
}
