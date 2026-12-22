/**
 * `automations` tRPC writes keep the server scheduler in sync, and manual
 * triggers dispatch to the owner's runner through it.
 */
import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

import { err, ok } from 'neverthrow';

import {
  scheduledAutomationCount,
  startAutomationScheduler,
  stopAutomationScheduler,
} from '../../services/automation-scheduler.js';
import type {
  StartThreadInput,
  startThreadOnRunner,
} from '../../services/runner-thread-launcher.js';
import { unreachableRunnerRequests } from '../helpers/builders-routes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedAutomation, seedProject, seedThread, seedUser } from '../helpers/test-db.js';

describe('automation procedures ↔ scheduler', () => {
  let t: TestApp;

  const call = async (userId: string, procedure: string, input: unknown, method = 'POST') => {
    const encoded = encodeURIComponent(JSON.stringify(input));
    const res = await t.app.request(
      `/api/trpc/automations.${procedure}${method === 'GET' ? `?input=${encoded}` : ''}`,
      {
        method,
        headers: { 'X-Test-User-Id': userId, 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(input),
      },
    );
    const body = await res.json();
    return { status: res.status, data: body.result?.data, error: body.error };
  };
  let launches: StartThreadInput[];
  let runnerOnline: boolean;

  const createJob = () => ({ stop() {}, nextRun: () => null });

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    t.cleanup();
    for (const id of ['user-1', 'user-2']) seedUser(t.db, id);
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/tmp/p1' });
    seedProject(t.db, { id: 'p2', userId: 'user-2', path: '/tmp/p2' });
    launches = [];
    runnerOnline = true;
    const launch: typeof startThreadOnRunner = async (input) => {
      launches.push(input);
      if (!runnerOnline) {
        return err({ kind: 'runner-unavailable', status: 502, message: 'No online runner' });
      }
      const threadId = `t-${launches.length}`;
      seedThread(t.db, { id: threadId, projectId: 'p1', userId: input.userId });
      return ok({ thread: { id: threadId }, threadId, runnerId: 'r1' });
    };
    await startAutomationScheduler({
      ports: { requests: unreachableRunnerRequests() },
      createJob,
      launch,
    });
  });

  afterEach(() => stopAutomationScheduler());

  test('creating an automation schedules it; disabling and deleting unschedule it', async () => {
    const res = await call('user-1', 'create', {
      projectId: 'p1',
      name: 'Nightly',
      prompt: 'look',
      schedule: '0 9 * * *',
    });
    expect(res.status).toBe(200);
    const { id } = res.data;
    expect(scheduledAutomationCount()).toBe(1);

    await call('user-1', 'update', { id, data: { enabled: false } });
    expect(scheduledAutomationCount()).toBe(0);

    await call('user-1', 'update', { id, data: { enabled: true } });
    expect(scheduledAutomationCount()).toBe(1);

    await call('user-1', 'remove', { id });
    expect(scheduledAutomationCount()).toBe(0);
  });

  test('an invalid schedule is refused on create (400), and nothing is created', async () => {
    const res = await call('user-1', 'create', {
      projectId: 'p1',
      name: 'Bad',
      prompt: 'look',
      schedule: 'every morning',
    });
    expect(res.status).toBe(400);
    // The client's save toast shows this message.
    expect(JSON.stringify(res.error)).toContain('is not a valid cron schedule');
    expect(scheduledAutomationCount()).toBe(0);
  });

  test('an invalid schedule is refused on update, and the stored one is kept', async () => {
    const created = await call('user-1', 'create', {
      projectId: 'p1',
      name: 'Nightly',
      prompt: 'look',
      schedule: '0 9 * * *',
    });
    const { id } = created.data;
    const res = await call('user-1', 'update', { id, data: { schedule: '61 * * * *' } });
    expect(res.status).toBe(400);
    const after = await call('user-1', 'get', { id }, 'GET');
    expect(after.data.schedule).toBe('0 9 * * *');
  });

  test('creating an automation on a project the caller cannot see → 404', async () => {
    const res = await call('user-1', 'create', {
      projectId: 'p2',
      name: 'Snoop',
      prompt: 'look',
      schedule: '0 9 * * *',
    });

    expect(res.status).toBe(404);
    expect(scheduledAutomationCount()).toBe(0);
  });

  test("the owner's manual trigger starts a run on their runner", async () => {
    seedAutomation(t.db, { id: 'a1', projectId: 'p1', userId: 'user-1', enabled: 0 });

    const res = await call('user-1', 'trigger', { id: 'a1' });

    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ ok: true, threadId: 't-1' });
    expect(launches.map((l) => l.userId)).toEqual(['user-1']);
  });

  test('another user triggering it → 404 and no dispatch', async () => {
    seedAutomation(t.db, { id: 'a1', projectId: 'p1', userId: 'user-1' });

    const res = await call('user-2', 'trigger', { id: 'a1' });

    expect(res.status).toBe(404);
    expect(launches).toEqual([]);
  });

  test('owner runner unavailable → 502, and the failed run is in the history', async () => {
    seedAutomation(t.db, { id: 'a1', projectId: 'p1', userId: 'user-1' });
    runnerOnline = false;

    const res = await call('user-1', 'trigger', { id: 'a1' });

    expect(res.status).toBe(502);
    const runs = (await call('user-1', 'runs', { id: 'a1' }, 'GET')).data;
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe('failed');
  });
});
