import { beforeEach, describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';

import { createSandboxProviderRegistry } from '@funny/sandbox';
import { fakeSandboxProviderEntry } from '@funny/sandbox/providers/fake';
import { expectOk } from '@funny/sandbox/testing';
import { Hono } from 'hono';

import type { ServerEnv } from '../../../lib/types.js';
import { createInfraRoutes } from '../../../routes/infra.js';
import { createInfraConnectionService } from '../../../services/thread-sandboxes/infra-connections.js';
import { sqlThreadSandboxStore } from '../../../services/thread-sandboxes/thread-sandbox-store.js';
import { present } from '../../helpers/builders-services.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
});

const add = (service: ReturnType<typeof createInfraConnectionService>, userId = 'alice') =>
  service.add(userId, { provider: 'fake', label: 'My fake', credential: 'fake-valid' });

describe('infra connection service', () => {
  test('validates, stores the credential encrypted and never returns it', async () => {
    const service = createInfraConnectionService(registry);
    const view = expectOk(await add(service));
    expect(view).toMatchObject({
      provider: 'fake',
      label: 'My fake',
      accountLabel: 'fake-account',
    });
    expect(JSON.stringify(view)).not.toContain('fake-valid');

    const stored = present(
      testDb.sqlite
        .query<{ credential_enc: string }, []>('SELECT credential_enc FROM infra_connections')
        .get(),
      'the stored connection',
    );
    expect(stored.credential_enc).not.toContain('fake-valid');

    const { provider } = expectOk(await service.providerFor('alice', view.id));
    expect((await provider.validate()).isOk()).toBe(true);
  });

  test('a credential the provider rejects is not stored', async () => {
    const service = createInfraConnectionService(registry);
    const result = await service.add('alice', {
      provider: 'fake',
      label: 'bad',
      credential: 'wrong',
    });
    expect(result.isErr() && result.error.kind).toBe('rejected');
    expect(expectOk(await service.list('alice'))).toHaveLength(0);
  });

  test('unknown providers and invalid config are refused', async () => {
    const service = createInfraConnectionService(registry);
    const unknown = await service.add('alice', { provider: 'nope', label: 'x', credential: 'k' });
    expect(unknown.isErr() && unknown.error.kind).toBe('unknown-provider');
    const config = await service.add('alice', {
      provider: 'fake',
      label: 'x',
      credential: 'fake-valid',
      config: { unexpected: true },
    });
    expect(config.isErr() && config.error.kind).toBe('invalid-config');
  });

  test('connections are invisible to other users', async () => {
    const service = createInfraConnectionService(registry);
    const view = expectOk(await add(service));
    expect(expectOk(await service.list('mallory'))).toHaveLength(0);
    for (const result of [
      await service.test('mallory', view.id),
      await service.remove('mallory', view.id),
      await service.providerFor('mallory', view.id),
    ]) {
      expect(result.isErr() && result.error.kind).toBe('not-found');
    }
    expect(expectOk(await service.list('alice'))).toHaveLength(1);
  });

  test('test re-validates and remove deletes', async () => {
    const service = createInfraConnectionService(registry);
    const view = expectOk(await add(service));
    expect(expectOk(await service.test('alice', view.id)).lastValidatedAt).toBeTruthy();
    expectOk(await service.remove('alice', view.id));
    expect(expectOk(await service.list('alice'))).toHaveLength(0);
  });
});

describe('infra routes', () => {
  const app = (userId = 'alice') => {
    const root = new Hono<ServerEnv>();
    root.use('*', async (c, next) => {
      c.set('userId', userId);
      await next();
    });
    root.route('/api/infra', createInfraRoutes(registry));
    return root;
  };

  test('lists providers with capabilities and manages connections without leaking secrets', async () => {
    const providers = await (await app().request('/api/infra/providers')).json();
    expect(providers.providers[0]).toMatchObject({ id: 'fake' });

    const created = await app().request('/api/infra/connections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'fake', label: 'Mine', credential: 'fake-valid' }),
    });
    expect(created.status).toBe(201);
    const body = await created.text();
    expect(body).not.toContain('fake-valid');

    const listed = await (await app().request('/api/infra/connections')).json();
    expect(listed.connections).toHaveLength(1);
    const others = await (await app('mallory').request('/api/infra/connections')).json();
    expect(others.connections).toHaveLength(0);
  });

  test('renames a connection; another user cannot, and an empty name is refused', async () => {
    const created = await app().request('/api/infra/connections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'fake', label: 'Mine', credential: 'fake-valid' }),
    });
    const { id } = await created.json();
    const rename = (label: string, userId = 'alice') =>
      app(userId).request(`/api/infra/connections/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label }),
      });

    const renamed = await rename('  Work InstaBox  ');
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ id, label: 'Work InstaBox' });
    expect((await rename('Stolen', 'mallory')).status).toBe(404);
    expect((await rename('   ')).status).toBe(400);

    const listed = await (await app().request('/api/infra/connections')).json();
    expect(listed.connections[0].label).toBe('Work InstaBox');
    // The credential still works after the rename.
    const tested = await app().request(`/api/infra/connections/${id}/test`, { method: 'POST' });
    expect(tested.status).toBe(200);
  });

  test('the owner sets how many machines a connection runs, or clears it', async () => {
    const created = await app().request('/api/infra/connections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'fake', label: 'Mine', credential: 'fake-valid' }),
    });
    const { id, maxMachines } = await created.json();
    expect(maxMachines).toBeNull();
    const change = (body: { maxMachines?: number | string | null }, userId = 'alice') =>
      app(userId).request(`/api/infra/connections/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const set = await change({ maxMachines: 200 });
    expect(await set.json()).toMatchObject({ label: 'Mine', maxMachines: 200 });
    for (const wrong of [0, 1.5, 1001, '5']) {
      expect((await change({ maxMachines: wrong })).status).toBe(400);
    }
    expect((await change({})).status).toBe(400);
    expect((await change({ maxMachines: 1 }, 'mallory')).status).toBe(404);
    expect(await (await change({ maxMachines: null })).json()).toMatchObject({ maxMachines: null });
  });

  test('rejected credentials answer 422 and malformed bodies 400', async () => {
    const rejected = await app().request('/api/infra/connections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'fake', label: 'Mine', credential: 'wrong' }),
    });
    expect(rejected.status).toBe(422);
    const malformed = await app().request('/api/infra/connections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'fake' }),
    });
    expect(malformed.status).toBe(400);
  });

  describe('thread sandbox routes', () => {
    const post = (userId: string, threadId: string, connectionId = 'conn-1') =>
      app(userId).request(`/api/infra/threads/${threadId}/sandbox`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ connectionId }),
      });
    const saved = { ...process.env };
    beforeEach(() => {
      seedProject(testDb.db, { id: 'px', userId: 'alice', path: '/tmp/px' });
      seedThread(testDb.db, { id: 't-1', projectId: 'px', userId: 'alice' });
      process.env.FUNNY_BUILD_COMMIT = 'd'.repeat(40);
      process.env.FUNNY_PUBLIC_URL = 'https://funny.example';
      // Set on a machine that Railway runs, where it would be the public URL.
      delete process.env.RAILWAY_PUBLIC_DOMAIN;
    });
    const restore = () => {
      for (const key of ['FUNNY_BUILD_COMMIT', 'FUNNY_PUBLIC_URL', 'RAILWAY_PUBLIC_DOMAIN']) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    };

    test('refuses without a known build commit', async () => {
      delete process.env.FUNNY_BUILD_COMMIT;
      // Outside a git checkout, so the local-HEAD fallback has nothing to use.
      const cwd = process.cwd();
      process.chdir(tmpdir());
      const res = await Promise.resolve(post('alice', 't-1')).finally(() => process.chdir(cwd));
      restore();
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('missing-build-commit');
    });

    test('without a public server URL, refuses a provider that cannot publish a port', async () => {
      delete process.env.FUNNY_PUBLIC_URL;
      const created = await app().request('/api/infra/connections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'fake', label: 'Mine', credential: 'fake-valid' }),
      });
      const connection = await created.json();
      const res = await app().request('/api/infra/threads/t-1/sandbox', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ connectionId: connection.id }),
      });
      restore();
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.code).toBe('no-runner-link');
      expect(body.error).toContain('cannot publish a port');
    });

    test('refuses another user’s thread and an already active sandbox', async () => {
      const foreign = await post('mallory', 't-1');
      expect(foreign.status).toBe(404);

      expectOk(
        await sqlThreadSandboxStore.put({
          threadId: 't-1',
          userId: 'alice',
          connectionId: 'conn-1',
          provider: 'fake',
          sandboxId: 'fake-1',
          runnerId: 'r-box',
          sizeId: 'default',
          variant: 'base',
          repoUrl: null,
          llmTokenHash: null,
          runnerLink: null,
          state: 'running',
          error: null,
          generation: 0,
          createdAt: '2026-10-31T00:00:00Z',
          updatedAt: '2026-10-31T00:00:00Z',
        }),
      );
      const active = await post('alice', 't-1');
      restore();
      expect(active.status).toBe(409);
      expect((await active.json()).code).toBe('already-provisioned');
    });

    test('the sandbox state is visible only to its owner', async () => {
      expectOk(
        await sqlThreadSandboxStore.put({
          threadId: 't-1',
          userId: 'alice',
          connectionId: 'conn-1',
          provider: 'fake',
          sandboxId: null,
          runnerId: null,
          sizeId: 'default',
          variant: 'base',
          repoUrl: null,
          llmTokenHash: null,
          runnerLink: null,
          state: 'provisioning',
          error: null,
          generation: 0,
          createdAt: '2026-10-31T00:00:00Z',
          updatedAt: '2026-10-31T00:00:00Z',
        }),
      );
      restore();
      const own = await app('alice').request('/api/infra/threads/t-1/sandbox');
      expect(own.status).toBe(200);
      expect((await own.json()).state).toBe('provisioning');
      const other = await app('mallory').request('/api/infra/threads/t-1/sandbox');
      expect(other.status).toBe(404);
    });

    test('refuses when the repository URL cannot be determined', async () => {
      const res = await post('alice', 't-1');
      restore();
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('repo-url-unknown');
    });

    test('reuses the repository of an earlier sandbox of the project when its runner is offline', async () => {
      seedThread(testDb.db, { id: 't-0', projectId: 'px', userId: 'alice' });
      expectOk(
        await sqlThreadSandboxStore.put({
          threadId: 't-0',
          userId: 'alice',
          connectionId: 'conn-1',
          provider: 'fake',
          sandboxId: 'fake-0',
          runnerId: 'r-old',
          sizeId: 'default',
          variant: 'base',
          repoUrl: 'https://github.com/acme/px.git',
          llmTokenHash: null,
          runnerLink: null,
          state: 'stopped',
          error: null,
          generation: 0,
          createdAt: '2026-10-31T00:00:00Z',
          updatedAt: '2026-10-31T00:00:00Z',
        }),
      );
      const created = await app().request('/api/infra/connections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'fake', label: 'Mine', credential: 'fake-valid' }),
      });
      const { id } = await created.json();
      const res = await post('alice', 't-1', id);
      const missing = await post('alice', 't-0', 'conn-gone');
      restore();
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ threadId: 't-1', state: 'queued' });
      // A connection that is gone is refused now, not found out by the thread later.
      expect(missing.status).toBe(409);
    });
  });
});
