/**
 * Malformed JSON bodies on the server's REST routes (issue #751): invalid JSON,
 * a body that is not an object, or a field of the wrong type answers 400, never
 * 500, and the checks that come before the body still answer first. Bodies of
 * runners of another version keep working.
 */

process.env.RUNNER_AUTH_SECRET = 'test-secret';

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import { mediaRoutes } from '../../routes/media.js';
import { getAdvertisedProviders } from '../../services/runner-manager.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedRunner, seedRunnerTask } from '../helpers/test-db.js';

const RUNNER = { 'X-Test-Is-Runner': 'true', 'X-Test-Runner-Id': 'r1' };

const REGISTER = { name: 'Laptop', hostname: 'laptop.local', os: 'linux' };

/** Per route: a body with a field of the wrong type, and the headers that reach the body. */
const ROUTES: [method: string, path: string, wrongType: object, headers?: HeadersInit][] = [
  ['POST', '/api/runners/register', { ...REGISTER, hostname: { a: 1 } }],
  ['POST', '/api/runners/enroll/start', { hostname: ['box'], os: 'linux' }],
  ['POST', '/api/runners/enroll/poll', { pollToken: { a: 1 } }],
  ['POST', '/api/runners/heartbeat', { activeThreadIds: 'none' }, RUNNER],
  ['POST', '/api/runners/tasks/result', { taskId: 7, success: true }, RUNNER],
  ['PUT', '/api/profile', { gitName: { first: 'A' } }],
  ['POST', '/api/invite-links/register', { token: 5, username: 'u', password: 'Password1234' }],
  ['POST', '/api/invite-links/accept', { token: 5 }],
  ['POST', '/api/media/sign', { path: 5 }],
];

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ userId: 'user-1' });
  t.app.route('/api/media', mediaRoutes);
});

beforeEach(() => {
  t.cleanup();
  seedRunner(t.db, { id: 'r1', userId: 'user-1', token: 'tok-1' });
});

describe('malformed request bodies', () => {
  const send = (method: string, path: string, body: string, headers: HeadersInit = {}) =>
    t.app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...Object.fromEntries(new Headers(headers)) },
      body,
    });

  test.each(ROUTES)('%s %s answers 400', async (method, path, wrongType, headers) => {
    for (const body of [JSON.stringify(wrongType), 'null', '[]', '{not json']) {
      const res = await send(method, path, body, headers);
      expect([body, res.status]).toEqual([body, 400]);
      expect(await res.json()).toEqual({ error: expect.any(String) });
    }
  });

  test('a runner route without a runner credential answers 401 before it reads the body', async () => {
    for (const path of ['/api/runners/heartbeat', '/api/runners/tasks/result']) {
      expect((await send('POST', path, '{not json')).status).toBe(401);
    }
  });

  test('a refused profile update stores nothing', async () => {
    const body = { gitEmail: 'a@example.com', setupCompleted: 'yes' };
    expect((await send('PUT', '/api/profile', JSON.stringify(body))).status).toBe(400);
    const profile = await (await t.requestAs('user-1').get('/api/profile')).json();
    expect(profile.gitEmail).toBeNull();
  });
});

describe('runners of another version', () => {
  const provider = {
    id: 'acme',
    label: 'Acme',
    models: { kind: 'dynamic', defaultModel: 'default', futureModelField: 1 },
    attachmentLimits: { inlineMaxBytes: 1, uploadMaxBytes: 2, hardMaxBytes: 3 },
    auth: { mode: 'runner-preauth' },
    futureField: { a: 1 },
  };

  test('registration keeps every field, ignores unknown ones and accepts null for absent', async () => {
    const res = await t.requestAs('user-1').post('/api/runners/register', {
      ...REGISTER,
      workspace: '/work',
      publicMediaUrl: 'https://media.example',
      providers: [provider],
      activeBuiltins: ['codex'],
      availableProviders: null,
      futureField: true,
    });
    expect(res.status).toBe(201);
    const { runnerId } = await res.json();
    const [row] = await t.db
      .select()
      .from(t.schema.runners)
      .where(eq(t.schema.runners.id, runnerId));
    expect(row).toMatchObject({
      ...REGISTER,
      workspace: '/work',
      publicMediaUrl: 'https://media.example',
    });
    expect(getAdvertisedProviders(runnerId)).toEqual([provider] as never);
  });

  test('a provider entry the server cannot read does not disconnect the runner', async () => {
    const res = await t.requestAsRunner('r1').post('/api/runners/heartbeat', {
      activeThreadIds: ['t1'],
      providers: [{ id: 'broken' }, provider],
      unavailableModels: 'none',
      futureField: true,
    });
    expect(res.status).toBe(200);
    expect(getAdvertisedProviders('r1')).toEqual([provider] as never);
  });

  test('a task result keeps its data and error', async () => {
    seedRunnerTask(t.db, { id: 'task-1', runnerId: 'r1', status: 'running' });
    const res = await t.requestAsRunner('r1').post('/api/runners/tasks/result', {
      taskId: 'task-1',
      success: false,
      data: { exitCode: 2, lines: ['a'] },
      error: 'boom',
      futureField: true,
    });
    expect(res.status).toBe(200);
    const [task] = await t.db
      .select()
      .from(t.schema.runnerTasks)
      .where(eq(t.schema.runnerTasks.id, 'task-1'));
    expect(task).toMatchObject({
      status: 'failed',
      resultData: '{"exitCode":2,"lines":["a"]}',
      resultError: 'boom',
    });
  });
});
