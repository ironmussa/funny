import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Linked Git worktrees keep their index and object store outside the checked
 * out directory. A sandbox that only lets the checkout be written otherwise makes `git add`
 * and `git commit` fail when they attempt to write that metadata.
 */
export async function gitMetadataDirectories(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
      { cwd },
    );
    return [
      ...new Set(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ];
  } catch {
    // Scratch threads and non-Git directories do not need extra writable roots.
    return [];
  }
}

/** What a sandboxed agent may write of a repository's git folders. */
export interface GitWritePaths {
  write: string[];
  /** Inside what it may write, or the checkout: what tells git which programs to run. */
  protect: string[];
}

/** What `git add`, `commit`, `branch` and `fetch` write in the folder a repository's worktrees share. */
const SHARED_GIT_DATA = ['objects', 'refs', 'logs', 'reftable', 'lfs'];

/**
 * The parts of `gitDirs` (`gitMetadataDirectories`) an agent held in a sandbox
 * needs to commit in `cwd`, without the ones that choose a program git runs.
 * funny runs git on the same checkout outside the sandbox, so a hook, a
 * `core.fsmonitor` or a link to another configuration would run there.
 *
 * A linked worktree writes its own folder and the shared data, never the shared
 * configuration and hooks; `commondir`, `gitdir` and the checkout's `.git` file
 * say where that configuration is. In a plain checkout the git folder is
 * writable but for its configuration and hooks. A path that does not exist is
 * left out of `write` (a sandbox cannot open it).
 */
export function gitWritePaths(cwd: string, gitDirs: readonly string[]): GitWritePaths {
  const [gitDir, commonDir] = gitDirs;
  if (!gitDir) return { write: [], protect: [] };
  if (!commonDir) {
    const settings = ['hooks', 'config', 'config.worktree'];
    return { write: [gitDir], protect: settings.map((name) => join(gitDir, name)) };
  }
  const shared = SHARED_GIT_DATA.map((name) => join(commonDir, name));
  const links = ['commondir', 'gitdir', 'config.worktree'].map((name) => join(gitDir, name));
  return {
    write: [gitDir, ...shared.filter((path) => existsSync(path))],
    protect: [...links, join(cwd, '.git')],
  };
}
