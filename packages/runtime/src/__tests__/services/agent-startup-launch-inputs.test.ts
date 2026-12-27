/**
 * The default launch inputs loader (openspec `agent-launch-plan`, D6): which
 * sources it asks, with what, and which it skips. Its sources are given as
 * fakes, so no module is stubbed.
 */
import { describe, expect, test, vi } from 'bun:test';

import type { PortAllocation } from '@funny/core/ports';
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
    effectiveToolLists: vi.fn(async () => ({
      policy: 'default' as const,
      allowedTools: ['Read'],
      disallowedTools: ['Bash'],
    })),
    prepareAgentGithub: vi.fn(async () => undefined),
    prepareReadOnlyStart: vi.fn(async () => null),
    loadProjectSecrets: vi.fn(async () => ok([{ name: 'STRIPE_KEY', value: 'sk' }])),
    buildAgentEnv: vi.fn(async () => ({ GIT_AUTHOR_NAME: 'Ada' })),
    loadFactoryGitConfig: vi.fn(async () => ({ GIT_CONFIG_COUNT: '0' })),
    takeSecretFiles: vi.fn(async () =>
      ok({ dir: '/home/u/.funny/secret-files/user-1/t1', values: [], files: [] }),
    ),
    grantArtifactCommand: vi.fn(async () => ({ FUNNY_ARTIFACT: '/bin/funny-artifact' })),
    grantCodeTourCommand: vi.fn(async () => ({})),
    readWorktreePorts: vi.fn((_cwd: string): PortAllocation[] => []),
    readSparseExcludedPaths: vi.fn(async (_cwd: string) => ['production/qa/']),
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
      secretFileValues: [],
      secretFiles: [],
      baseEnv: {
        GIT_AUTHOR_NAME: 'Ada',
        FUNNY_SECRET_FILES_DIR: '/home/u/.funny/secret-files/user-1/t1',
        FUNNY_ARTIFACT: '/bin/funny-artifact',
      },
      factoryGit: null,
      sparseExcluded: [],
      worktreePorts: [],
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

describe('secret files (agent-secret-requests)', () => {
  test('their values are kept for redaction and never enter the environment', async () => {
    const { loader } = sources({
      takeSecretFiles: vi.fn(async () =>
        ok({
          dir: '/s/u/t1',
          values: [{ name: 'API_KEY', value: 'file-value-123' }],
          files: [{ requestId: 'r1', name: 'API_KEY', expiresAt: '2026-12-17T10:00:00.000Z' }],
        }),
      ),
    });
    const loaded = await loader.loadEnvironment({ ...environmentRequest, thread: thread() });
    expect(loaded.secretFileValues).toEqual([{ name: 'API_KEY', value: 'file-value-123' }]);
    // Listed in the system prompt by name: never the value.
    expect(loaded.secretFiles).toEqual([
      { requestId: 'r1', name: 'API_KEY', expiresAt: '2026-12-17T10:00:00.000Z' },
    ]);
    expect(loaded.baseEnv?.FUNNY_SECRET_FILES_DIR).toBe('/s/u/t1');
    expect(JSON.stringify(loaded.baseEnv)).not.toContain('file-value-123');
  });

  test('a value the runner could not write stops the start', async () => {
    const { loader } = sources({
      takeSecretFiles: vi.fn(async () => err('Could not write the secret file for API_KEY')),
    });
    await expect(
      loader.loadEnvironment({ ...environmentRequest, thread: thread() }),
    ).rejects.toThrow('Could not write the secret file');
  });

  test('a read-only start takes none', async () => {
    const takeSecretFiles = vi.fn(async () => ok({ dir: '/s', values: [], files: [] }));
    const { loader } = sources({
      prepareReadOnlyStart: vi.fn(async () => READ_ONLY),
      takeSecretFiles,
    });
    await loader.loadEnvironment({ ...environmentRequest, thread: thread() });
    expect(takeSecretFiles).not.toHaveBeenCalled();
  });
});

describe('the funny-artifact command', () => {
  test('is granted to the thread and its owner', async () => {
    const { fakes, loader } = sources();
    await loader.loadEnvironment({ ...environmentRequest, thread: thread() });
    expect(fakes.grantArtifactCommand).toHaveBeenCalledWith({ threadId: 't1', userId: 'user-1' });
  });

  test('a read-only thread and a sandbox thread get no token', async () => {
    for (const overrides of [{ readOnly: 1 }, { runtime: 'sandbox' }]) {
      const { fakes, loader } = sources();
      const loaded = await loader.loadEnvironment({
        ...environmentRequest,
        thread: thread(overrides as Partial<RuntimeThreadRecord>),
      });
      expect(fakes.grantArtifactCommand).not.toHaveBeenCalled();
      expect(loaded.baseEnv?.FUNNY_ARTIFACT).toBeUndefined();
    }
  });

  test('reads the ports of the directory it runs in', async () => {
    const web = { groupName: 'web', port: 4174, envVars: ['PORT'] };
    const { fakes, loader } = sources({ readWorktreePorts: vi.fn(() => [web]) });
    const loaded = await loader.loadEnvironment({
      ...environmentRequest,
      cwd: '/wt',
      thread: thread(),
    });
    expect(fakes.readWorktreePorts).toHaveBeenCalledWith('/wt');
    expect(loaded.worktreePorts).toEqual([web]);
  });

  test("a worktree thread reads its checkout's sparse state, a local one does not", async () => {
    const worktree = sources();
    const loaded = await worktree.loader.loadEnvironment({
      ...environmentRequest,
      cwd: '/wt',
      thread: thread({ mode: 'worktree', worktreePath: '/wt' }),
    });
    expect(worktree.fakes.readSparseExcludedPaths).toHaveBeenCalledWith('/wt');
    expect(loaded.sparseExcluded).toEqual(['production/qa/']);

    const local = sources();
    const full = await local.loader.loadEnvironment({ ...environmentRequest, thread: thread() });
    expect(local.fakes.readSparseExcludedPaths).not.toHaveBeenCalled();
    expect(full.sparseExcluded).toEqual([]);
  });
});
