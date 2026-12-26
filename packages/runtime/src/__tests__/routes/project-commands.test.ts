/**
 * /api/projects/:id/commands/* decides who may run a shell command on the
 * runner's machine and in which directory (security CR-6: a missing check here
 * is remote code execution). The routes, `requireAdmin`, `requireProject` and
 * `requireThread` are the real ones; the stored rows are a fake and
 * `command-runner` is a mock, so no command runs.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { StartupCommand } from '@funny/shared';
import { forbidden } from '@funny/shared/errors';
import { Hono } from 'hono';
import { err, ok, okAsync } from 'neverthrow';

import type { IStartupCommandsService } from '../../services/server-interfaces.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { buildProject, buildThreadRecord, createServiceProviderFake } from '../helpers/builders.js';
import { unmockedExport } from '../helpers/unmocked-export.js';

/** What the runner knows of the command asked about; null while it does not run. */
const running: { metrics: Record<string, number> | null } = { metrics: null };
const runner = {
  startCommand: vi.fn((..._args: unknown[]) => okAsync(undefined)),
  stopCommand: vi.fn(async (_commandId: string) => {}),
  isCommandRunningForProject: vi.fn(
    (_commandId: string, _projectId: string) => running.metrics !== null,
  ),
  getCommandMetricsForProject: vi.fn((_commandId: string, _projectId: string) => running.metrics),
};
mock.module('../../services/command-runner.js', () => ({
  ...runner,
  parseRssByPid: unmockedExport,
  readRssByPid: unmockedExport,
  stopAllCommands: unmockedExport,
  stopCommandsByCwd: unmockedExport,
}));

const { projectCommandsRoutes } = await import('../../routes/projects/commands-routes.js');

// ── Stored rows ────────────────────────────────────────────────

const CALLER = 'caller';
const OTHER = 'other-user';
const ORG = 'org-1';

/** The caller's own project. */
const own = buildProject({ id: 'own', path: '/work/own', userId: CALLER });
/** The caller's second project. */
const second = buildProject({ id: 'second', path: '/work/second', userId: CALLER });
/** Another user's project the caller cannot access. */
const foreign = buildProject({ id: 'foreign', path: '/other/foreign', userId: OTHER });
/** Another user's project the caller collaborates on, from their own checkout. */
const joined = buildProject({ id: 'joined', path: '/other/joined', userId: OTHER });
const JOINED_CALLER_PATH = '/work/joined-checkout';
/** Another user's project shared with the caller's organization. */
const team = buildProject({ id: 'team', path: '/other/team', userId: OTHER });
const projects = [own, second, foreign, joined, team];

function buildCommand(projectId: string): StartupCommand {
  return {
    id: `${projectId}-dev`,
    projectId,
    label: `${projectId} dev server`,
    command: `run ${projectId}`,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}
const commands = projects.map((project) => buildCommand(project.id));

const threads = [
  buildThreadRecord({
    id: 'own-worktree',
    projectId: own.id,
    userId: CALLER,
    worktreePath: '/work/trees/own-1',
  }),
  buildThreadRecord({ id: 'own-local', projectId: own.id, userId: CALLER, worktreePath: null }),
  buildThreadRecord({
    id: 'others-thread',
    projectId: own.id,
    userId: OTHER,
    worktreePath: '/other/trees/own-2',
  }),
  buildThreadRecord({
    id: 'second-worktree',
    projectId: second.id,
    userId: CALLER,
    worktreePath: '/work/trees/second-1',
  }),
];

const getCommand = vi.fn(async (cmdId: string, projectId: string) =>
  commands.find((command) => command.id === cmdId && command.projectId === projectId),
);

function installServices(overrides: Parameters<typeof createServiceProviderFake>[0] = {}): void {
  resetServices();
  setServices(
    createServiceProviderFake({
      projects: {
        getProject: async (id) => projects.find((project) => project.id === id),
        resolveProjectPath: async (projectId, userId) =>
          projectId === joined.id && userId === CALLER
            ? ok(JOINED_CALLER_PATH)
            : err(forbidden('Not a member')),
        isProjectInOrg: async (projectId, orgId) => projectId === team.id && orgId === ORG,
      },
      threads: { getThread: async (id) => threads.find((thread) => thread.id === id) },
      startupCommands: { getCommand },
      ...overrides,
    }),
  );
}

// ── Requests ───────────────────────────────────────────────────

interface StartBody {
  threadId?: string;
  autoRestart?: boolean;
  maxRestarts?: number;
  restartWindowSec?: number;
}

/** Sends a request as the caller, an admin in no organization unless `as` says otherwise. */
async function send(
  method: 'GET' | 'POST',
  path: string,
  { body, as = {} }: { body?: StartBody; as?: { userRole?: string; organizationId?: string } } = {},
): Promise<{ status: number; body: unknown }> {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', CALLER);
    c.set('userRole', as.userRole ?? 'admin');
    c.set('organizationId', as.organizationId ?? null);
    await next();
  });
  app.route('/projects', projectCommandsRoutes);
  const res = await app.request(`/projects/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** Starts the project's own command. */
const start = (projectId: string, body?: StartBody, as?: { organizationId?: string }) =>
  send('POST', `${projectId}/commands/${projectId}-dev/start`, { body, as });

/** The directory the one started command was given. */
function startedIn(): unknown {
  expect(runner.startCommand).toHaveBeenCalledTimes(1);
  return runner.startCommand.mock.calls[0]?.[2];
}

beforeEach(() => {
  vi.clearAllMocks();
  running.metrics = null;
  installServices();
});

afterEach(() => {
  resetServices();
});

// ── Tests ──────────────────────────────────────────────────────

describe.each(['start', 'stop'])('who may %s a command', (action) => {
  function expectNothingRan(): void {
    expect(runner.startCommand).not.toHaveBeenCalled();
    expect(runner.stopCommand).not.toHaveBeenCalled();
  }

  test('a non-admin is refused, in their own project too', async () => {
    const res = await send('POST', `own/commands/own-dev/${action}`, { as: { userRole: 'user' } });

    expect(res.status).toBe(403);
    expectNothingRan();
  });

  test('a project the caller cannot access is refused', async () => {
    const res = await send('POST', `foreign/commands/foreign-dev/${action}`, {
      as: { organizationId: ORG },
    });

    expect(res.status).toBe(403);
    expectNothingRan();
  });

  test('a command id of another project is not found', async () => {
    const res = await send('POST', `own/commands/second-dev/${action}`);

    expect(res.status).toBe(404);
    expect(getCommand).toHaveBeenCalledWith('second-dev', 'own');
    expectNothingRan();
  });
});

describe('start', () => {
  test("another user's thread is refused, in the caller's own project too", async () => {
    const res = await start('own', { threadId: 'others-thread' });

    expect(res.status).toBe(403);
    expect(runner.startCommand).not.toHaveBeenCalled();
  });

  test("the caller's thread of another project is refused", async () => {
    const res = await start('own', { threadId: 'second-worktree' });

    expect(res.status).toBe(400);
    expect(runner.startCommand).not.toHaveBeenCalled();
  });

  test('runs the stored command in the project directory when no thread is given', async () => {
    const res = await start('own');

    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(runner.startCommand.mock.calls).toEqual([
      ['own-dev', 'run own', '/work/own', 'own', 'own dev server', undefined],
    ]);
  });

  test("runs in the thread's worktree", async () => {
    expect((await start('own', { threadId: 'own-worktree' })).status).toBe(200);
    expect(startedIn()).toBe('/work/trees/own-1');
  });

  test('runs in the project directory when the thread has no worktree', async () => {
    expect((await start('own', { threadId: 'own-local' })).status).toBe(200);
    expect(startedIn()).toBe('/work/own');
  });

  test("runs in a collaborator's own checkout, not the owner's", async () => {
    expect((await start('joined')).status).toBe(200);
    expect(startedIn()).toBe(JOINED_CALLER_PATH);
  });

  test("a project shared with the caller's organization may be started", async () => {
    expect((await start('team', undefined, { organizationId: ORG })).status).toBe(200);
    expect(startedIn()).toBe('/other/team');
  });

  test('passes the restart options on, with the window in milliseconds', async () => {
    const res = await start('own', { autoRestart: true, maxRestarts: 4, restartWindowSec: 90 });

    expect(res.status).toBe(200);
    expect(runner.startCommand.mock.calls[0]?.[5]).toEqual({
      autoRestart: true,
      maxRestarts: 4,
      restartWindow: 90_000,
    });
  });
});

test('an allowed stop stops that command', async () => {
  const res = await send('POST', 'own/commands/own-dev/stop');

  expect(res).toEqual({ status: 200, body: { ok: true } });
  expect(runner.stopCommand.mock.calls).toEqual([['own-dev']]);
});

describe('status and metrics', () => {
  test.each(['status', 'metrics'])(
    '%s needs the project, and a command of that project',
    async (read) => {
      // A running command, so that only the checks can refuse to show it.
      running.metrics = { uptime: 1 };

      expect((await send('GET', `foreign/commands/foreign-dev/${read}`)).status).toBe(403);
      expect((await send('GET', `own/commands/second-dev/${read}`)).status).toBe(404);
      expect(runner.isCommandRunningForProject).not.toHaveBeenCalled();
      expect(runner.getCommandMetricsForProject).not.toHaveBeenCalled();
    },
  );

  test('a running command answers its status and metrics', async () => {
    running.metrics = { uptime: 1200, restartCount: 1, memoryUsageKB: 64 };

    expect(await send('GET', 'own/commands/own-dev/status')).toEqual({
      status: 200,
      body: { running: true },
    });
    expect(await send('GET', 'own/commands/own-dev/metrics')).toEqual({
      status: 200,
      body: running.metrics,
    });
    expect(runner.isCommandRunningForProject).toHaveBeenCalledWith('own-dev', 'own');
    expect(runner.getCommandMetricsForProject).toHaveBeenCalledWith('own-dev', 'own');
  });

  test('metrics of a command that is not running are not found', async () => {
    const res = await send('GET', 'own/commands/own-dev/metrics');

    expect(res).toEqual({ status: 404, body: { error: 'Command not running' } });
  });
});

describe('processes declared in .funny.json and the Procfile', () => {
  let dir = '';
  const listCommands = vi.fn(async (_projectId: string) => [
    { ...buildCommand('own'), id: 'web-id', label: 'web', command: 'old web' },
    { ...buildCommand('own'), id: 'worker-id', label: 'worker', command: 'run worker' },
  ]);
  const createCommand = vi.fn<IStartupCommandsService['createCommand']>(async () => undefined);
  const updateCommand = vi.fn<IStartupCommandsService['updateCommand']>(async () => {});

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'funny-sync-processes-'));
    writeFileSync(
      join(dir, '.funny.json'),
      JSON.stringify({ processes: [{ name: 'web', command: 'web from funny.json' }] }),
    );
    writeFileSync(
      join(dir, 'Procfile'),
      'web: web from procfile\nworker: run worker\nclock: run clock\n',
    );
    installServices({
      projects: { getProject: async () => ({ ...own, path: dir }) },
      startupCommands: { listCommands, createCommand, updateCommand },
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('sync creates the missing, updates the changed and leaves the equal one', async () => {
    const res = await send('POST', 'own/sync-processes');

    // web (changed, .funny.json wins) and clock (missing); worker is equal.
    expect(res).toEqual({ status: 200, body: { synced: 2, total: 3 } });
    expect(listCommands.mock.calls).toEqual([['own']]);
    expect(updateCommand.mock.calls).toEqual([
      ['web-id', 'own', { label: 'web', command: 'web from funny.json' }],
    ]);
    expect(createCommand.mock.calls).toEqual([
      [{ projectId: 'own', label: 'clock', command: 'run clock' }],
    ]);
  });

  test('sync-config counts the processes each file declares', async () => {
    const res = await send('POST', 'own/sync-config');

    expect(res).toEqual({ status: 200, body: { processes: 4 } });
  });

  test.each(['sync-processes', 'sync-config'])('%s is refused to a non-admin', async (route) => {
    const res = await send('POST', `own/${route}`, { as: { userRole: 'user' } });

    expect(res.status).toBe(403);
    expect(createCommand).not.toHaveBeenCalled();
    expect(updateCommand).not.toHaveBeenCalled();
  });
});
