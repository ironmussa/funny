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

/** Environment variables, with the appended `GIT_CONFIG_*` entries. */
interface GitConfigEnv {
  [name: string]: string;
}

/**
 * `extra`'s `GIT_CONFIG_*` entries added after the ones `env` already has (or,
 * without them, the `inheritedCount` the agent inherits from the runner), so
 * neither set overwrites the other.
 */
export function appendGitConfigEnv(
  env: Record<string, string> | undefined,
  extra: Record<string, string>,
  inheritedCount: string | undefined,
): GitConfigEnv {
  const base = Number(env?.GIT_CONFIG_COUNT ?? inheritedCount ?? 0) || 0;
  const count = Number(extra.GIT_CONFIG_COUNT ?? 0) || 0;
  const merged: GitConfigEnv = { ...env };
  for (let i = 0; i < count; i++) {
    const key = extra[`GIT_CONFIG_KEY_${i}`];
    const value = extra[`GIT_CONFIG_VALUE_${i}`];
    if (key === undefined || value === undefined) continue;
    merged[`GIT_CONFIG_KEY_${base + i}`] = key;
    merged[`GIT_CONFIG_VALUE_${base + i}`] = value;
  }
  if (count > 0) merged.GIT_CONFIG_COUNT = String(base + count);
  return merged;
}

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
