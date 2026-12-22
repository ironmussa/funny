/**
 * The factory's git configuration in its agents' environment (openspec
 * factory-integration 3.1): added after any GIT_CONFIG_* already there, only
 * for a factory thread that may write.
 */
import { describe, expect, test } from 'bun:test';

import { appendGitConfigEnv } from '@funny/core/git';

import {
  loadFactoryGitConfig,
  receivesFactoryGit,
} from '../../services/agent-startup/factory-git.js';

const RERERE = {
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'rerere.enabled',
  GIT_CONFIG_VALUE_0: 'true',
  GIT_CONFIG_KEY_1: 'rerere.autoUpdate',
  GIT_CONFIG_VALUE_1: 'true',
};

describe('appendGitConfigEnv', () => {
  test('appends after the entries the environment already has', () => {
    const env = {
      PATH: '/bin',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.helper',
      GIT_CONFIG_VALUE_0: '!gh auth git-credential',
    };
    const merged = appendGitConfigEnv(env, RERERE, '5');
    expect(merged).toEqual({
      ...env,
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_1: 'rerere.enabled',
      GIT_CONFIG_VALUE_1: 'true',
      GIT_CONFIG_KEY_2: 'rerere.autoUpdate',
      GIT_CONFIG_VALUE_2: 'true',
    });
  });

  test('without entries of its own, appends after the inherited count', () => {
    expect(appendGitConfigEnv({ PATH: '/bin' }, RERERE, '2')).toEqual({
      PATH: '/bin',
      GIT_CONFIG_COUNT: '4',
      GIT_CONFIG_KEY_2: 'rerere.enabled',
      GIT_CONFIG_VALUE_2: 'true',
      GIT_CONFIG_KEY_3: 'rerere.autoUpdate',
      GIT_CONFIG_VALUE_3: 'true',
    });
  });

  test('with nothing inherited, starts at 0', () => {
    expect(appendGitConfigEnv(undefined, RERERE, undefined)).toEqual(RERERE);
  });
});

describe('receivesFactoryGit', () => {
  test('a factory thread that writes', () => {
    expect(receivesFactoryGit({ source: 'factory' }, false)).toBe(true);
  });

  test('a read-only role and a thread a person started are left alone', () => {
    expect(receivesFactoryGit({ source: 'factory' }, true)).toBe(false);
    expect(receivesFactoryGit({ source: 'web' }, false)).toBe(false);
    expect(receivesFactoryGit(undefined, false)).toBe(false);
  });
});

describe('loadFactoryGitConfig', () => {
  test('gives the rerere configuration', async () => {
    const env = await loadFactoryGitConfig();
    const keys = Object.entries(env ?? {})
      .filter(([name]) => name.startsWith('GIT_CONFIG_KEY_'))
      .map(([, key]) => key);
    expect(keys).toContain('rerere.enabled');
  });
});
