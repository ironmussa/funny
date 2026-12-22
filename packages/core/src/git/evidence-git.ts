/**
 * Git for answers something is decided on (the factory's regression proof, its
 * change delta, its `integrate` step), run in a repository an agent can write.
 *
 * An agent that writes the repository can make git read another commit than the
 * one named (a replace ref, a graft, a forged commit graph) or run its own
 * program in the middle of a command (a hook, a file system monitor). These
 * runs ignore all of them. They do not make the repository trustworthy: its
 * other configuration (filters, merge drivers, the address of `origin`) still
 * applies, so a decision needs a check of its own on the server.
 */

import { devNull } from 'node:os';

import { gitNetwork, gitRead, gitWrite, type ProcessOptions } from './process.js';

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

/** Given through the environment, which wins over the repository's own configuration. */
const EVIDENCE_CONFIG = {
  GIT_CONFIG_COUNT: '3',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: devNull,
  GIT_CONFIG_KEY_1: 'core.fsmonitor',
  GIT_CONFIG_VALUE_1: 'false',
  GIT_CONFIG_KEY_2: 'core.commitGraph',
  GIT_CONFIG_VALUE_2: 'false',
};

const withEvidenceEnv = (options: ProcessOptions): ProcessOptions => ({
  ...options,
  env: {
    ...appendGitConfigEnv(options.env, EVIDENCE_CONFIG, process.env.GIT_CONFIG_COUNT),
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_GRAFT_FILE: devNull,
  },
});

/** `gitRead`, `gitWrite` and `gitNetwork` without what the repository's writer can put in the way. */
export const evidenceGit = {
  read: (args: string[], options: ProcessOptions = {}) => gitRead(args, withEvidenceEnv(options)),
  write: (args: string[], options: ProcessOptions = {}) => gitWrite(args, withEvidenceEnv(options)),
  network: (args: string[], options: ProcessOptions = {}) =>
    gitNetwork(args, withEvidenceEnv(options)),
};
