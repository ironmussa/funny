import { execFile } from 'child_process';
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
