/**
 * Runs in a sandbox (openspec automation-workspace, group 4), against the real
 * scheduler, database and runner resolution. The sandbox itself is fake: its
 * thread, its row and its runner exist, its machine does not.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';

import type { CheckResult } from '@funny/shared/contracts/automation-checks';
import { eq } from 'drizzle-orm';

import * as schema from '../../db/schema.js';
import type { CreationPayload } from '../../modules/threads/index.js';
import type { ThreadSandboxRow } from '../../services/thread-sandboxes/thread-sandbox-store.js';
import { AutomationRunner } from '../helpers/automation-runner.js';
import { buildThreadSandboxRow, launchedThread } from '../helpers/builders-services.js';
import { FakeRunnerPresencePort } from '../helpers/runner-port-fakes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedAutomation,
  seedMessage,
  seedProject,
  seedRunner,
  seedThread,
  seedUser,
} from '../helpers/test-db.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

/** The machines destroyed: of a kept thread, and of a deleted one. */
const retired: string[] = [];
const destroyed: string[] = [];
let providerDown = false;
const lifecycle = await import('../../services/thread-sandboxes/sandbox-lifecycle.js');
mock.module('../../services/thread-sandboxes/sandbox-lifecycle.js', () => ({
  ...lifecycle,
  retireThreadSandbox: async (id: string) => {
    if (providerDown) return false;
    retired.push(id);
    return true;
  },
  destroyThreadSandbox: async (id: string) => void destroyed.push(id),
}));

const { runAutomation, startAutomationScheduler, stopAutomationScheduler } =
  await import('../../services/automation-scheduler.js');
const { onAutomationThreadTerminal } = await import('../../services/automation-runs.js');
const { workspacesSettled } = await import('../../services/automation-workspace.js');
const { notifySandboxThreadFailed } =
  await import('../../services/thread-sandboxes/sandbox-thread-failures.js');
const { resetRunnerScopeCache } = await import('../../services/runner-scope.js');
const { automationsPort } = await import('../../trpc/ports/automations.js');

const CHECK = { command: 'scan', findings_exit_codes: [0], timeout_minutes: 10 };
const good = (...lines: string[]): CheckResult => ({
  ok: true,
  commit: 'c0ffee',
  branch: 'main',
  lines,
});

describe('an automation that runs in a sandbox', () => {
  let t: TestApp;
  let runner: AutomationRunner;
  let presence: FakeRunnerPresencePort;
  let launches: Array<{ userId: string; body: CreationPayload }>;
  let sandbox: Partial<ThreadSandboxRow> & { thread: string };
  let sweep: () => Promise<void>;

  const automation = () => t.db.select().from(schema.automations).get()!;
  const lastRun = () => t.db.select().from(schema.automationRuns).all().at(-1)!;
  const threadIds = () =>
    t.db
      .select()
      .from(schema.threads)
      .all()
      .map(({ id }) => id);

  /** The owner's sandbox for the project. */
  const configure = (variant = 'base') =>
    t.db
      .insert(schema.projectSandboxSettings)
      .values({
        projectId: 'p1',
        userId: 'alice',
        connectionId: 'conn-1',
        sizeId: 'small',
        variant,
        updatedAt: '2030-01-01',
      })
      .run();

  /** A sandbox comes up (or not) as the launcher leaves it. */
  const launchSandbox = async (userId: string, body: CreationPayload) => {
    launches.push({ userId, body });
    const id = `s-${launches.length}`;
    const { thread: status, ...row } = sandbox;
    seedThread(t.db, { id, projectId: 'p1', userId, status, runtime: 'sandbox', readOnly: 1 });
    t.db
      .insert(schema.threadSandboxes)
      .values(buildThreadSandboxRow({ threadId: id, userId, ...row }))
      .run();
    if (!body.holdAgent) seedMessage(t.db, { id: `prompt-${id}`, threadId: id, role: 'user' });
    seedRunner(t.db, {
      id: `r-${id}`,
      userId,
      token: `r-${id}`,
      hostname: `r-${id}`,
      role: 'sandbox',
      threadId: id,
      status: 'online',
    });
    runner.available.add(`r-${id}`);
    presence.owners.set(`r-${id}`, userId);
    resetRunnerScopeCache();
    return launchedThread(id, 'sandbox');
  };

  async function run() {
    const started = await runAutomation(automation());
    if (started.isOk()) await started.value.finished;
    await workspacesSettled();
    return started;
  }
  async function endAgent(threadId: string, status: string) {
    runner.finish(threadId, status);
    await onAutomationThreadTerminal(threadId, status);
    await workspacesSettled();
  }

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    t.cleanup();
    t.db.delete(schema.threadSandboxes).run();
    resetRunnerScopeCache();
    runner = new AutomationRunner(t);
    presence = new FakeRunnerPresencePort();
    launches = [];
    sandbox = { thread: 'idle', state: 'running' };
    retired.length = 0;
    destroyed.length = 0;
    providerDown = false;
    seedUser(t.db, 'alice');
    seedProject(t.db, { id: 'p1', userId: 'alice', path: '/repo' });
    // Her own runner is not connected: a sandbox does not need it.
    seedRunner(t.db, { id: 'r-alice', userId: 'alice', role: 'general', status: 'offline' });
    seedAutomation(t.db, {
      id: 'a',
      projectId: 'p1',
      userId: 'alice',
      prompt: 'group them',
      provider: 'claude',
      runsIn: 'sandbox',
      checkConfig: JSON.stringify(CHECK),
    });
    await startAutomationScheduler({
      ports: { requests: runner, presence },
      createJob: () => ({ stop: () => {}, nextRun: () => new Date('2031-01-01') }),
      startSweep: (onSweep) => {
        sweep = onSweep;
        return { stop: () => {} };
      },
      checkPollMs: 1,
      launch: runner.launch,
      launchSandbox,
    });
  });

  afterEach(() => stopAutomationScheduler());

  test('its check and its agent run on the machine of its thread, held until there are findings', async () => {
    configure();
    runner.check = () => good('dead a.ts');
    await run();
    expect(runner.launches).toEqual([]);
    expect(launches).toHaveLength(1);
    expect(launches[0]!.userId).toBe('alice');
    expect(launches[0]!.body).toMatchObject({
      source: 'automation',
      holdAgent: true,
      readOnly: true,
      disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
    });
    expect(launches[0]!.body).not.toHaveProperty('mode');
    expect(new Set(runner.requests.map(({ runnerId }) => runnerId))).toEqual(new Set(['r-s-1']));
    expect(runner.starts[0]!.roleInputs).toEqual({ 'findings.md': 'dead a.ts\n' });
    expect(lastRun()).toMatchObject({ status: 'running', threadId: 's-1' });
    expect(retired).toEqual([]);

    await endAgent('s-1', 'completed');
    expect([retired, destroyed, threadIds()]).toEqual([['s-1'], [], ['s-1']]);
    expect(lastRun().workspaceClearedAt).not.toBeNull();
  });

  test('with nothing new the thread and its machine go', async () => {
    configure();
    await run();
    expect([retired, destroyed, threadIds()]).toEqual([[], ['s-1'], []]);
    expect(lastRun()).toMatchObject({ status: 'completed', threadId: null });
  });

  test('a machine that could not be destroyed is tried again by the sweep', async () => {
    configure();
    runner.check = () => good('a');
    providerDown = true;
    await run();
    await endAgent('s-1', 'completed');
    expect(lastRun().workspaceClearedAt).toBeNull();
    providerDown = false;
    await sweep();
    expect(retired).toEqual(['s-1']);
    expect(lastRun().workspaceClearedAt).not.toBeNull();
  });

  test('a machine that does not come up fails the run with why, and nothing is checked', async () => {
    configure();
    sandbox = { thread: 'failed', state: 'failed', error: 'the provider is full' };
    await run();
    expect(runner.checks).toEqual([]);
    expect(lastRun()).toMatchObject({
      status: 'failed',
      summary: 'Its workspace could not be prepared: the provider is full',
    });
    expect(threadIds()).toEqual([]);
  });

  test('without a check, a machine that fails later ends the run at once', async () => {
    configure();
    t.db.update(schema.automations).set({ checkConfig: null }).run();
    sandbox = { thread: 'setting_up', state: 'queued' };
    await run();
    expect(launches[0]!.body).toMatchObject({ readOnly: true });
    expect(launches[0]!.body).not.toHaveProperty('holdAgent');
    expect(lastRun().status).toBe('running');
    // The server writes this status itself: no runner reports it.
    runner.finish('s-1', 'failed');
    await notifySandboxThreadFailed('s-1');
    expect(lastRun()).toMatchObject({ status: 'failed', threadId: 's-1' });
  });

  test.each([
    ['no sandbox', null, 'claude', 'no sandbox for this project'],
    ['a Windows sandbox', 'windows', 'claude', 'Windows'],
    ['another provider', 'base', 'codex', 'cannot run codex'],
  ])('with %s a run fails and never uses the other place', async (_n, variant, provider, why) => {
    if (variant) configure(variant);
    t.db.update(schema.automations).set({ provider }).where(eq(schema.automations.id, 'a')).run();
    const refused = (await run())._unsafeUnwrapErr();
    expect(refused.message).toContain(why);
    expect([launches, runner.launches]).toEqual([[], []]);
    expect(lastRun()).toMatchObject({ status: 'failed', threadId: null });

    const saved = await automationsPort.update('alice', 'a', { provider, runsIn: 'sandbox' });
    expect(saved._unsafeUnwrapErr()).toMatchObject({ status: 400 });
    // Turning it off, or renaming it, is still possible.
    expect((await automationsPort.update('alice', 'a', { enabled: false })).isOk()).toBe(true);
  });

  test('it is saved once its owner has a sandbox', async () => {
    const input = { projectId: 'p1', name: 'n', prompt: 'p', schedule: '0 9 * * *' };
    const create = () => automationsPort.create('alice', { ...input, runsIn: 'sandbox' });
    expect((await create())._unsafeUnwrapErr().status).toBe(400);
    configure();
    expect((await create())._unsafeUnwrap().runsIn).toBe('sandbox');
  });
});
