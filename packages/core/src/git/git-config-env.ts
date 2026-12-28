/** Git configuration given to one command through its environment (`GIT_CONFIG_*`). */

/** Environment variables, with the appended `GIT_CONFIG_*` entries. */
interface GitConfigEnv {
  [name: string]: string;
}

/**
 * `extra`'s `GIT_CONFIG_*` entries added after the ones `env` already has (or,
 * without them, the `inheritedCount` the process inherits), so neither set
 * overwrites the other.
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
