/**
 * Routing under project-runner-binding: pinned projects never fall back,
 * projectless work only lands on general runners, and unauthenticated
 * callbacks never reach a dedicated runner.
 */
import { describe, test, expect, beforeEach } from 'bun:test';

import { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import {
  findAnyRunnerForUser,
  findRunnerForProject,
  removeRunner,
} from '../../services/runner-manager.js';
import {
  describeResolutionFailure,
  explainUnresolved,
  resolveRunner,
  uncacheThread,
} from '../../services/runner-resolver.js';
import {
  resetRunnerScopeCache,
  setDefaultRunner,
  setProjectRunner,
} from '../../services/runner-scope.js';
import {
  createTestDb,
  seedProject,
  seedRunner,
  seedRunnerProjectAssignment,
  seedThread,
} from '../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let presence: RunnerGrpcSessionRegistry;

async function bindTestDb() {
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
}

function runner(id: string, role: 'general' | 'dedicated', online = true, userId = 'alice') {
  seedRunner(testDb.db, {
    id,
    userId,
    role,
    token: `tok-${id}`,
    hostname: id,
    httpUrl: null,
    status: online ? 'online' : 'offline',
  });
  if (online) presence.activate(id, { invalidate: () => {} }, userId);
}

const resolve = (path: string, query: Record<string, string> = {}, userId = 'alice') =>
  resolveRunner(path, query, userId, presence);

beforeEach(async () => {
  presence = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 10_000 });
  resetRunnerScopeCache();
  for (const t of ['t-x', 't-y', 't-scratch']) uncacheThread(t);
  await bindTestDb();
  seedProject(testDb.db, { id: 'px', userId: 'alice', path: '/home/alice/x' });
  seedProject(testDb.db, { id: 'py', userId: 'alice', path: '/home/alice/y' });
  seedThread(testDb.db, { id: 't-x', projectId: 'px', userId: 'alice' });
  seedThread(testDb.db, { id: 't-y', projectId: 'py', userId: 'alice' });
});

describe('pinned project', () => {
  test('routes only to its dedicated runner', async () => {
    runner('laptop', 'general');
    runner('rx', 'dedicated');
    seedRunnerProjectAssignment(testDb.db, { runnerId: 'laptop', projectId: 'px' });
    await setProjectRunner('px', 'alice', 'rx');

    expect(await resolve('/api/threads/t-x/message')).toEqual({ runnerId: 'rx' });
    expect(await resolve('/api/projects/px/branches')).toEqual({ runnerId: 'rx' });
    // Other projects keep using the general runner, never the dedicated one.
    expect(await resolve('/api/threads/t-y/message')).toEqual({ runnerId: 'laptop' });
  });

  test('dedicated runner offline → no fallback to the general runner', async () => {
    runner('laptop', 'general');
    runner('rx', 'dedicated', false);
    seedRunnerProjectAssignment(testDb.db, { runnerId: 'laptop', projectId: 'px' });
    await setProjectRunner('px', 'alice', 'rx');

    expect(await resolve('/api/threads/t-x/message')).toBeNull();
    expect(await resolve('/api/projects/px/branches')).toBeNull();
    expect(await explainUnresolved('/api/threads/t-x/message', {}, 'alice')).toBe(
      'project-runner-offline',
    );
    expect(await findRunnerForProject('px', 'alice')).toBeNull();
  });

  test('a project whose runner was removed is served by nobody until one is chosen', async () => {
    runner('laptop', 'general');
    runner('rx', 'general');
    await setDefaultRunner('alice', 'laptop');
    await setProjectRunner('px', 'alice', 'rx');
    await removeRunner('rx');
    expect(await resolve('/api/threads/t-x/message')).toBeNull();
    expect(await explainUnresolved('/api/threads/t-x/message', {}, 'alice')).toBe(
      'runner-not-chosen',
    );
    await setProjectRunner('px', 'alice', 'laptop');
    expect(await resolve('/api/threads/t-x/message')).toEqual({ runnerId: 'laptop' });
  });

  test('findRunnerForProject uses the pinned runner and the project path until it reports a checkout', async () => {
    runner('laptop', 'general');
    runner('rx', 'dedicated');
    seedRunnerProjectAssignment(testDb.db, {
      runnerId: 'laptop',
      projectId: 'px',
      localPath: '/home/alice/x',
    });
    await setProjectRunner('px', 'alice', 'rx');
    const found = await findRunnerForProject('px', 'alice');
    expect(found?.runner.runnerId).toBe('rx');
    expect(found?.localPath).toBe('/home/alice/x');
  });
});

describe('dedicated runners stay inside their scope', () => {
  test('a dedicated runner never serves another project, even when it is the only one online', async () => {
    runner('laptop', 'general', false);
    runner('rx', 'dedicated');
    await setProjectRunner('px', 'alice', 'rx');
    expect(await resolve('/api/threads/t-y/message')).toBeNull();
    expect(await explainUnresolved('/api/threads/t-y/message', {}, 'alice')).toBe(
      'general-runner-offline',
    );
    expect(await findRunnerForProject('py', 'alice')).toBeNull();
  });

  test('projectless work only lands on general runners', async () => {
    runner('rx', 'dedicated');
    seedThread(testDb.db, {
      id: 't-scratch',
      projectId: null,
      userId: 'alice',
      isScratch: 1,
    });
    expect(await resolve('/api/browse/list')).toBeNull();
    expect(await resolve('/api/threads/t-scratch/message')).toBeNull();
    expect(await findAnyRunnerForUser('alice')).toBeNull();

    runner('laptop', 'general');
    expect(await resolve('/api/browse/list')).toEqual({ runnerId: 'laptop' });
    expect(await resolve('/api/threads/t-scratch/message')).toEqual({ runnerId: 'laptop' });
    expect(await findAnyRunnerForUser('alice')).toBe('laptop');
  });
});

describe('several runners and none chosen', () => {
  test('nothing is guessed: the user is asked to choose', async () => {
    runner('home', 'general');
    runner('dev', 'general');
    seedRunnerProjectAssignment(testDb.db, { runnerId: 'dev', projectId: 'px' });

    for (const path of ['/api/threads/t-x/message', '/api/browse/list']) {
      expect(await resolve(path)).toBeNull();
      expect(await explainUnresolved(path, {}, 'alice')).toBe('runner-not-chosen');
    }
    expect(describeResolutionFailure('runner-not-chosen').error).toContain('Choose one');
    expect(await findRunnerForProject('px', 'alice')).toBeNull();
    expect(await findAnyRunnerForUser('alice')).toBeNull();

    // The project's own choice is enough for the project.
    await setProjectRunner('px', 'alice', 'dev');
    expect(await resolve('/api/threads/t-x/message')).toEqual({ runnerId: 'dev' });
    expect(await resolve('/api/browse/list')).toBeNull();
  });
});

describe('the default runner', () => {
  test('is the only one used, and nothing replaces it while it is offline', async () => {
    runner('home', 'general', false);
    runner('dev', 'general');
    // The other machine holds a checkout and ran the thread before.
    seedRunnerProjectAssignment(testDb.db, { runnerId: 'dev', projectId: 'px' });
    await setDefaultRunner('alice', 'home');

    expect(await resolve('/api/threads/t-x/message')).toBeNull();
    expect(await resolve('/api/browse/list')).toBeNull();
    expect(await findRunnerForProject('px', 'alice')).toBeNull();
    expect(await findAnyRunnerForUser('alice')).toBeNull();
    expect(await explainUnresolved('/api/browse/list', {}, 'alice')).toBe('general-runner-offline');
    expect(await explainUnresolved('/api/threads/t-x/message', {}, 'alice')).toBe(
      'project-runner-offline',
    );
  });

  test('serves a project only another runner reported, from its stored path', async () => {
    runner('home', 'general');
    runner('dev', 'general');
    seedRunnerProjectAssignment(testDb.db, { runnerId: 'dev', projectId: 'px' });
    await setDefaultRunner('alice', 'home');

    expect(await resolve('/api/threads/t-x/message')).toEqual({ runnerId: 'home' });
    const found = await findRunnerForProject('px', 'alice');
    expect(found?.runner.runnerId).toBe('home');
    expect(found?.localPath).toBe('/home/alice/x');
  });
});

describe('a thread request that names another project', () => {
  test("goes to the thread's own project, and so do the ones after it", async () => {
    runner('laptop', 'general');
    runner('rx', 'dedicated');
    await setProjectRunner('px', 'alice', 'rx');
    const route = '/api/threads/t-x/message';
    expect(await resolve(route, { projectId: 'py' })).toEqual({ runnerId: 'rx' });
    expect(await resolve(route)).toEqual({ runnerId: 'rx' });
    expect(await resolve('/api/threads/t-y/message', { projectId: 'px' })).toEqual({
      runnerId: 'laptop',
    });
  });
});

describe('cache invalidation', () => {
  test('pinning a project re-routes a cached thread immediately', async () => {
    runner('laptop', 'general');
    runner('rx', 'dedicated');
    expect(await resolve('/api/threads/t-x/message')).toEqual({ runnerId: 'laptop' });
    await setProjectRunner('px', 'alice', 'rx');
    expect(await resolve('/api/threads/t-x/message')).toEqual({ runnerId: 'rx' });
  });
});
