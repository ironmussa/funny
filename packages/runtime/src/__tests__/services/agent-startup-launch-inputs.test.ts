/**
 * The default launch inputs loader (openspec `agent-launch-plan`, D6): which
 * sources it asks, with what, and which it skips. Its sources are given as
 * fakes, so no module is stubbed.
 */
import { describe, expect, test, vi } from 'bun:test';

import { err, ok } from 'neverthrow';

import {
  createLaunchInputsLoader,
  type LaunchInputsSources,
} from '../../services/agent-startup/launch-inputs.js';
import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';

const READ_ONLY = {
  env: {},
  options: { readOnly: true as const, readOnlyHiddenPaths: ['/data'] },
};

function thread(overrides: Partial<RuntimeThreadRecord> = {}): RuntimeThreadRecord {
  return {
    id: 't1',
    userId: 'user-1',
    projectId: 'proj-1',
    mode: 'local',
    status: 'pending',
    ...overrides,
  } as RuntimeThreadRecord;
}

function sources(overrides: Partial<LaunchInputsSources> = {}) {
  const fakes = {
    resolveActiveAgentProfile: vi.fn(async () => ({ profile: null, env: {} })),
    resolveAgentTooling: vi.fn(async () => ({ disallowedTools: ['Bash'] })),
    prepareAgentGithub: vi.fn(async () => undefined),
    prepareReadOnlyStart: vi.fn(async () => null),
    loadProjectSecrets: vi.fn(async () => ok([{ name: 'STRIPE_KEY', value: 'sk' }])),
    buildAgentEnv: vi.fn(async () => ({ GIT_AUTHOR_NAME: 'Ada' })),
    loadFactoryGitConfig: vi.fn(async () => ({ GIT_CONFIG_COUNT: '0' })),
    ...overrides,
  };
  return { fakes, loader: createLaunchInputsLoader(fakes as LaunchInputsSources) };
}

const toolingRequest = {
  threadId: 't1',
  projectPath: '/repo',
  provider: 'claude' as const,
  cwd: '/repo',
};

const environmentRequest = {
  threadId: 't1',
  cwd: '/repo',
  provider: 'claude' as const,
  assetsDir: '/tmp/assets',
};

describe('loadTooling', () => {
  test("project MCP servers are read from the agent profile's Claude config dir", async () => {
    const { fakes, loader } = sources({
      resolveActiveAgentProfile: vi.fn(async () => ({
        profile: { id: 'p1', name: 'Work', provider: 'claude' },
        env: { CLAUDE_CONFIG_DIR: '/tmp/claude-work' },
      })),
    });

    const loaded = await loader.loadTooling({ ...toolingRequest, thread: thread() });

    expect(fakes.resolveAgentTooling).toHaveBeenCalledWith(
      expect.objectContaining({ projectPath: '/repo', claudeConfigDir: '/tmp/claude-work' }),
    );
    expect(loaded.profile.profile?.id).toBe('p1');
    expect(loaded.tooling).toEqual({ disallowedTools: ['Bash'] });
  });
});

describe('loadEnvironment', () => {
  test('a project thread gets its secrets and the variables funny sets', async () => {
    const { fakes, loader } = sources();

    const loaded = await loader.loadEnvironment({ ...environmentRequest, thread: thread() });

    expect(fakes.prepareAgentGithub).toHaveBeenCalledWith('t1');
    expect(fakes.loadProjectSecrets).toHaveBeenCalledWith('t1');
    expect(fakes.buildAgentEnv).toHaveBeenCalledWith({
      threadId: 't1',
      userId: 'user-1',
      provider: 'claude',
      assetsDir: '/tmp/assets',
    });
    expect(loaded).toEqual({
      readOnly: null,
      secrets: [{ name: 'STRIPE_KEY', value: 'sk' }],
      baseEnv: { GIT_AUTHOR_NAME: 'Ada' },
      factoryGit: null,
    });
  });

  test('a scratch thread asks for no secrets', async () => {
    const { fakes, loader } = sources();

    const loaded = await loader.loadEnvironment({
      ...environmentRequest,
      thread: thread({ isScratch: true, projectId: '' }),
    });

    expect(fakes.loadProjectSecrets).not.toHaveBeenCalled();
    expect(loaded.secrets).toEqual([]);
  });

  test('a secret that cannot be read stops the load, before anything else is built', async () => {
    const { fakes, loader } = sources({
      loadProjectSecrets: vi.fn(async () =>
        err('The project secret STRIPE_KEY cannot be decrypted.'),
      ),
    });

    await expect(
      loader.loadEnvironment({ ...environmentRequest, thread: thread() }),
    ).rejects.toThrow('STRIPE_KEY cannot be decrypted');
    expect(fakes.buildAgentEnv).not.toHaveBeenCalled();
  });

  test('the factory git configuration is prepared only for a factory thread that writes', async () => {
    const writer = sources();
    const loaded = await writer.loader.loadEnvironment({
      ...environmentRequest,
      thread: thread({ source: 'factory' }),
    });
    expect(loaded.factoryGit).toEqual({ GIT_CONFIG_COUNT: '0' });

    const reviewer = sources({ prepareReadOnlyStart: vi.fn(async () => READ_ONLY) });
    const readOnly = await reviewer.loader.loadEnvironment({
      ...environmentRequest,
      thread: thread({ source: 'factory' }),
    });
    expect(reviewer.fakes.loadFactoryGitConfig).not.toHaveBeenCalled();
    expect(readOnly).toEqual(expect.objectContaining({ readOnly: READ_ONLY, factoryGit: null }));

    const person = sources();
    await person.loader.loadEnvironment({ ...environmentRequest, thread: thread() });
    expect(person.fakes.loadFactoryGitConfig).not.toHaveBeenCalled();
  });
});
