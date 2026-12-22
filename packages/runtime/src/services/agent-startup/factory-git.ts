/**
 * The issue factory's git configuration for its agents (openspec
 * factory-integration 3.1): an implementing agent that merges the base in by
 * itself gets the same rerere and merge driver as the `integrate` step, through
 * `GIT_CONFIG_*` in its environment. Nothing is written to the repository's
 * config or attributes, which the user's own checkout shares.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import { factoryGitConfigEnv } from '@funny/core/git';

/** Where the factory's git configuration files live on this runner. */
export const factoryGitDir = () => join(homedir(), '.funny', 'factory-git');

/** Whether a thread's agent gets the factory's git configuration: one the factory started that may write (a read-only role never merges). */
export function receivesFactoryGit(
  thread: { source?: string | null } | undefined,
  readOnly: boolean,
): boolean {
  return thread?.source === 'factory' && !readOnly;
}

/**
 * The factory's `GIT_CONFIG_*` variables (writing its configuration files
 * under `factoryGitDir()` first), or null when they cannot be prepared: the
 * agent then starts with git's own configuration.
 */
export async function loadFactoryGitConfig(): Promise<Record<string, string> | null> {
  const git = await factoryGitConfigEnv(factoryGitDir());
  return git.isOk() ? git.value.env : null;
}
