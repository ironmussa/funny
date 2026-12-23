/**
 * `funny_settings_get` on the server (`services/agent-settings/`): who may ask,
 * decided from the stored thread, and an answer in which no secret, email or
 * account name can appear. Real database, access rule and settings services;
 * GitHub, the project's runner and the runner build are stubbed.
 */
process.env.RUNNER_AUTH_SECRET = 'test-secret';

import { beforeEach, describe, expect, test } from 'bun:test';

import { createSandboxProviderRegistry } from '@funny/sandbox';
import { fakeSandboxProviderEntry } from '@funny/sandbox/providers/fake';
import { expectOk } from '@funny/sandbox/testing';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync } from 'neverthrow';

import {
  createAgentSettings,
  SETTINGS_TOOL_WORDS,
  type AgentSettingsDeps,
} from '../../services/agent-settings/agent-settings.js';
import {
  createOwnerSettings,
  type OwnerSettingsSources,
} from '../../services/agent-settings/owner-settings.js';
import { loadThreadRow, ownerToolAccess } from '../../services/factory/engine/index.js';
import type { IssueError } from '../../services/github-app/token-issuer.js';
import { upsertProfile } from '../../services/profile-service.js';
import { projectAccessAllows } from '../../services/project-access.js';
import { lineHasSteerShare } from '../../services/thread-lineage.js';
import { createInfraConnectionService } from '../../services/thread-sandboxes/infra-connections.js';
import { createProjectSandboxSettingsService } from '../../services/thread-sandboxes/project-sandbox-settings.js';
import { createTestDb, seedProject, seedThread } from '../helpers/test-db.js';

const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));
let testDb: ReturnType<typeof createTestDb>;

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice', name: 'Shop' });
  seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice' });
});

interface Setup extends Partial<OwnerSettingsSources> {
  sandboxRunner?: boolean;
  read?: AgentSettingsDeps['read'];
}

const settingsFor = (setup: Setup = {}, threadId = 't1', runnerOwnerId = 'alice') =>
  createAgentSettings({
    loadThread: loadThreadRow,
    hasSteerShare: lineHasSteerShare,
    sandboxThreadOfRunner: async () => (setup.sandboxRunner ? 't1' : null),
    access: (thread, facts) => ownerToolAccess(thread, true, facts, SETTINGS_TOOL_WORDS),
    canView: (userId, projectId) => projectAccessAllows(userId, projectId, 'view'),
    read:
      setup.read ??
      createOwnerSettings({
        registry,
        sandboxUnavailable: async () => null,
        resolveRepo: async () => 'o/r',
        issueToken: (repo) =>
          okAsync({ token: 'ghs_app_secret', expiresAt: 'later', repo, level: 'write' }),
        ...setup,
      }),
  })({ threadId, runnerId: 'r1', runnerOwnerId });

const connectSandbox = async (userId: string, label: string) => {
  const connections = createInfraConnectionService(registry);
  const { id } = expectOk(
    await connections.add(userId, { provider: 'fake', label, credential: 'fake-valid' }),
  );
  return { id, projectSandboxes: createProjectSandboxSettingsService(connections) };
};

const share = async (threadId: string) => {
  const { repos } = await import('../../db/repos.js');
  await repos.threadShares().createShare({
    threadId,
    sharedWithUserId: 'bob',
    sharedByUserId: 'alice',
    level: 'steer',
  });
};

describe('who may read the settings', () => {
  test.each([
    ['a sandbox thread', { runtime: 'sandbox' }, 'sandbox'],
    ['a read-only thread', { readOnly: 1 }, 'read-only'],
    ['a scratch thread', { isScratch: 1, projectId: null }, 'need a thread in a project'],
    ['a factory thread', { source: 'factory' }, 'the factory started'],
    ['a fork of a thread that is gone', { source: 'fork', parentThreadId: 'gone' }, 'no longer'],
  ] as const)('%s is refused', async (_name, fields, words) => {
    seedThread(testDb.db, { id: 'x', projectId: 'p1', userId: 'alice', ...fields });
    const error = (await settingsFor({}, 'x'))._unsafeUnwrapErr();
    expect(error.kind).toBe('refused');
    expect(error.message).toContain(words);
  });

  test('a sandbox runner is refused whatever thread it names', async () => {
    expect((await settingsFor({ sandboxRunner: true }))._unsafeUnwrapErr().kind).toBe('refused');
  });

  test('a thread shared for steering is refused, and so is one it started', async () => {
    seedThread(testDb.db, {
      id: 'child',
      projectId: 'p1',
      userId: 'alice',
      source: 'agent-spawn',
      parentThreadId: 't1',
    });
    expect((await settingsFor({}, 'child')).isOk()).toBe(true);
    await share('t1');
    for (const id of ['t1', 'child']) {
      expect((await settingsFor({}, id))._unsafeUnwrapErr().message).toBe(
        SETTINGS_TOOL_WORDS.steerShared,
      );
    }
  });

  test('another user’s runner, and a missing thread, find no thread', async () => {
    for (const result of [await settingsFor({}, 't1', 'bob'), await settingsFor({}, 'nope')]) {
      expect(result._unsafeUnwrapErr().message).toBe('Thread not found.');
    }
  });

  test('an owner who lost access to the project reads nothing', async () => {
    seedProject(testDb.db, { id: 'p2', userId: 'bob', path: '/tmp/bob' });
    seedThread(testDb.db, { id: 'old', projectId: 'p2', userId: 'alice' });
    expect((await settingsFor({}, 'old'))._unsafeUnwrapErr()).toEqual({
      kind: 'not-found',
      message: 'Project not found.',
    });
  });
});

describe('what it answers', () => {
  test('a project with nothing set up', async () => {
    const settings = (await settingsFor({ resolveRepo: async () => null }))._unsafeUnwrap();
    expect(settings).toMatchObject({
      project: { name: 'Shop', newThreadMode: null, provider: null, model: null },
      sandbox: { connection: null, connections: [], factorySandbox: false, unavailable: null },
      credentials: { claudeForSandboxes: false, github: false },
      githubApp: { access: 'repository-unknown' },
      factory: { enabled: false, flow: null },
    });
    expect(settings.credentials.providers.every(({ configured }) => !configured)).toBe(true);
  });

  test('the sandbox, credentials and defaults of the owner, not of another member', async () => {
    const { id, projectSandboxes } = await connectSandbox('alice', 'My machines');
    await connectSandbox('bob', 'Bob machines');
    expectOk(await projectSandboxes.save('alice', 'p1', { mode: 'sandbox', connectionId: id }));
    await upsertProfile('alice', { providerKey: { id: 'claude-subscription', value: 'sk-1' } });
    await upsertProfile('alice', { providerKey: { id: 'openai', value: 'sk-2' } });
    await upsertProfile('bob', { providerKey: { id: 'gemini', value: 'sk-3' } });
    await testDb.db
      .update(testDb.schema.projects)
      .set({ defaultProvider: 'claude', defaultModel: 'sonnet', defaultMode: 'local' })
      .where(eq(testDb.schema.projects.id, 'p1'));

    const settings = (await settingsFor())._unsafeUnwrap();
    // The member's own choice, not the legacy projects.default_mode.
    expect(settings.project).toMatchObject({
      newThreadMode: 'sandbox',
      provider: 'claude',
      model: 'sonnet',
    });
    expect(settings.sandbox.connection).toMatchObject({
      label: 'My machines',
      provider: 'fake',
      status: 'ready',
      variant: 'base',
    });
    expect(settings.sandbox.connections.map(({ label }) => label)).toEqual(['My machines']);
    expect(settings.credentials.claudeForSandboxes).toBe(true);
    expect(settings.credentials.providers.filter((p) => p.configured)).toEqual([
      { id: 'openai', configured: true },
    ]);
  });

  test('a connection whose credential cannot be decrypted is unusable', async () => {
    const { id, projectSandboxes } = await connectSandbox('alice', 'Broken');
    expectOk(await projectSandboxes.save('alice', 'p1', { mode: 'sandbox', connectionId: id }));
    await testDb.db.update(testDb.schema.infraConnections).set({ credentialEnc: 'garbage' });
    expect((await settingsFor())._unsafeUnwrap().sandbox.connection?.status).toBe('unusable');
  });

  test.each([
    ['not-configured', 'not-configured'],
    ['not-installed', 'not-installed'],
    ['no-access', 'no-access'],
    ['not-reachable', 'not-reachable'],
    ['github-error', 'unknown'],
  ] as const)('a GitHub App refusal %s reads as %s', async (kind, access) => {
    const issueToken = () => errAsync<never, IssueError>({ kind, message: 'internal detail' });
    const settings = (await settingsFor({ issueToken }))._unsafeUnwrap();
    expect(settings.githubApp).toEqual({ access });
  });
});

describe('no secret can appear in the answer', () => {
  test('values planted in every source stay on the server', async () => {
    const { id, projectSandboxes } = await connectSandbox('alice', 'Machines');
    expectOk(await projectSandboxes.save('alice', 'p1', { mode: 'sandbox', connectionId: id }));
    await testDb.db.update(testDb.schema.infraConnections).set({
      accountLabel: 'planted-account@example.com',
      configJson: JSON.stringify({ apiToken: 'planted-config' }),
    });
    for (const key of ['claude-subscription', 'github', 'openai', 'planted-key-id']) {
      await upsertProfile('alice', { providerKey: { id: key, value: `planted-${key}` } });
    }
    await upsertProfile('alice', { gitName: 'planted-name', gitEmail: 'planted@example.com' });
    await testDb.db
      .update(testDb.schema.projects)
      .set({ systemPrompt: 'planted-prompt', path: '/planted/path' });

    const settings = (
      await settingsFor({
        sandboxUnavailable: async () => 'push it to https://planted-user:planted-pw@github.com/o/r',
      })
    )._unsafeUnwrap();
    expect(settings.credentials).toMatchObject({ claudeForSandboxes: true, github: true });
    expect(settings.sandbox.unavailable).toBe('push it to https://github.com/o/r');

    const text = JSON.stringify(settings);
    expect(text).not.toContain('planted');
    expect(text).not.toContain('fake-valid');
    expect(text).not.toContain('ghs_app_secret');
    expect(text).not.toContain('@');
    const profiles = await testDb.db.select().from(testDb.schema.userProfiles);
    const stored: Record<string, string> = JSON.parse(profiles[0]?.providerKeys ?? '{}');
    expect(Object.keys(stored)).toHaveLength(4);
    for (const ciphertext of Object.values(stored)) expect(text).not.toContain(ciphertext);
  });

  test('a field a source adds by mistake is dropped, at any depth', async () => {
    const real = (await settingsFor())._unsafeUnwrap();
    const leaky = {
      ...real,
      token: 'planted',
      credentials: { ...real.credentials, value: 'planted' },
      sandbox: {
        ...real.sandbox,
        connections: [
          { label: 'M', provider: 'fake', lastValidatedAt: null, credentialEnc: 'planted' },
        ],
      },
    };
    const settings = (await settingsFor({ read: async () => leaky }))._unsafeUnwrap();
    expect(JSON.stringify(settings)).not.toContain('planted');
    expect(settings.sandbox.connections).toHaveLength(1);
  });

  test('a failure answers no cause', async () => {
    const read = async () => {
      throw new Error('Failed query: planted');
    };
    expect((await settingsFor({ read }))._unsafeUnwrapErr()).toEqual({
      kind: 'storage',
      message: 'The settings could not be read.',
    });
  });
});
