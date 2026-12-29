import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { FunnyProjectConfig } from '@funny/shared';

import { WORKTREE_DIR_NAME } from '../git/worktree.js';
import {
  createCommandQueues,
  ordinal,
  postCreateCommands,
  queueLimit,
  resolveSetupSettings,
  setupWorktree,
  type CommandQueues,
} from '../ports/index.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('resolveSetupSettings', () => {
  test('defaults without a setup block', () => {
    expect(resolveSetupSettings({})).toEqual({
      concurrency: 2,
      timeoutMs: 120_000,
      retries: 1,
      queues: {},
    });
  });

  test('keeps values in range', () => {
    const s = resolveSetupSettings({
      setup: { concurrency: 4, timeoutMs: 300_000, retries: 0, queues: { install: 3 } },
    });
    expect(s).toEqual({ concurrency: 4, timeoutMs: 300_000, retries: 0, queues: { install: 3 } });
  });

  test('each out-of-range value falls back to its default', () => {
    const s = resolveSetupSettings({
      setup: { concurrency: 0, timeoutMs: 5, retries: 9, queues: { install: 99, ok: 2 } },
    });
    expect(s).toEqual({ concurrency: 2, timeoutMs: 120_000, retries: 1, queues: { ok: 2 } });
    expect(resolveSetupSettings({ setup: { concurrency: 1.5 } }).concurrency).toBe(2);
  });

  test('queue limits: setup, checks and other queues', () => {
    const s = resolveSetupSettings({ setup: { concurrency: 3, queues: { install: 4 } } });
    expect(queueLimit(s, 'setup')).toBe(3);
    expect(queueLimit(s, 'install')).toBe(4);
    expect(queueLimit(s, 'checks')).toBe(2);
    expect(queueLimit(s, 'other')).toBe(1);
  });
});

describe('postCreateCommands', () => {
  test('reads both entry forms; blanks are skipped', () => {
    expect(
      postCreateCommands({
        postCreate: ['bun install', { cmd: 'gen', queue: 'install' }, { cmd: 'x' }, '  '],
      }),
    ).toEqual([
      { cmd: 'bun install', queue: 'setup' },
      { cmd: 'gen', queue: 'install' },
      { cmd: 'x', queue: 'setup' },
    ]);
  });
});

describe('createCommandQueues', () => {
  let queues: CommandQueues;
  let dir: string;
  beforeEach(() => {
    queues = createCommandQueues();
    dir = mkdtempSync(join(tmpdir(), 'queues-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('the third waiter waits until a place frees, and is told its place', async () => {
    const a = await queues.acquire({ project: dir, queue: 'setup', limit: 2 });
    await queues.acquire({ project: dir, queue: 'setup', limit: 2 });
    const positions: number[] = [];
    let granted = false;
    const third = queues
      .acquire({ project: dir, queue: 'setup', limit: 2, onPosition: (p) => positions.push(p) })
      .then((r) => {
        granted = true;
        return r;
      });
    await tick();
    expect(granted).toBe(false);
    expect(positions).toEqual([1]);
    a();
    await third;
    expect(granted).toBe(true);
  });

  test('positions move as the line moves', async () => {
    const holder = await queues.acquire({ project: dir, queue: 'q', limit: 1 });
    const first = queues.acquire({ project: dir, queue: 'q', limit: 1 });
    const seen: number[] = [];
    const second = queues.acquire({
      project: dir,
      queue: 'q',
      limit: 1,
      onPosition: (p) => seen.push(p),
    });
    holder();
    const r1 = await first;
    expect(seen).toEqual([2, 1]);
    r1();
    (await second)();
  });

  test('other projects and other queues do not wait', async () => {
    const other = mkdtempSync(join(tmpdir(), 'queues-other-'));
    try {
      await queues.acquire({ project: dir, queue: 'setup', limit: 1 });
      await queues.acquire({ project: other, queue: 'setup', limit: 1 });
      await queues.acquire({ project: dir, queue: 'checks', limit: 1 });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test('a double release frees one place only', async () => {
    const a = await queues.acquire({ project: dir, queue: 'q', limit: 1 });
    a();
    a();
    await queues.acquire({ project: dir, queue: 'q', limit: 1 });
    let second = false;
    void queues.acquire({ project: dir, queue: 'q', limit: 1 }).then(() => (second = true));
    await tick();
    expect(second).toBe(false);
  });

  test('an aborted waiter leaves the line and frees nothing', async () => {
    const holder = await queues.acquire({ project: dir, queue: 'q', limit: 1 });
    const controller = new AbortController();
    const aborted = queues.acquire({
      project: dir,
      queue: 'q',
      limit: 1,
      signal: controller.signal,
    });
    const seen: number[] = [];
    const next = queues.acquire({
      project: dir,
      queue: 'q',
      limit: 1,
      onPosition: (p) => seen.push(p),
    });
    controller.abort();
    await expect(aborted).rejects.toBeDefined();
    expect(seen).toEqual([2, 1]);
    expect(queues.snapshot(dir)).toEqual([{ queue: 'q', holders: 1, waiting: 1 }]);
    holder();
    (await next)();
    expect(queues.snapshot(dir)).toEqual([]);
  });

  test('a double release while others work does not let one more in', async () => {
    const a = await queues.acquire({ project: dir, queue: 'q', limit: 2 });
    await queues.acquire({ project: dir, queue: 'q', limit: 2 });
    a();
    a();
    await queues.acquire({ project: dir, queue: 'q', limit: 2 });
    expect(queues.snapshot(dir)).toEqual([{ queue: 'q', holders: 2, waiting: 0 }]);
  });

  test('a request already given up takes no place, though one is free', async () => {
    const signal = AbortSignal.abort();
    const refused = queues.acquire({ project: dir, queue: 'q', limit: 1, signal });
    await expect(refused).rejects.toBeInstanceOf(Error);
    const release = await queues.acquire({ project: dir, queue: 'q', limit: 1 });
    expect(queues.snapshot(dir)).toEqual([{ queue: 'q', holders: 1, waiting: 0 }]);
    release();
  });

  test('giving up says why; without a reason that is an error it still rejects with one', async () => {
    await queues.acquire({ project: dir, queue: 'q', limit: 1 });
    const rejectionOf = async (reason: unknown) => {
      const controller = new AbortController();
      const waiting = queues.acquire({
        project: dir,
        queue: 'q',
        limit: 1,
        signal: controller.signal,
      });
      controller.abort(reason);
      return waiting.catch((error: unknown) => error);
    };
    const stopped = new Error('the thread was deleted');
    expect(await rejectionOf(stopped)).toBe(stopped);
    expect(await rejectionOf('stop')).toBeInstanceOf(Error);
  });

  test('a signal that fires after the place was given takes nobody else out of the line', async () => {
    const controller = new AbortController();
    const holder = await queues.acquire({ project: dir, queue: 'q', limit: 1 });
    const second = queues.acquire({
      project: dir,
      queue: 'q',
      limit: 1,
      signal: controller.signal,
    });
    const third = queues.acquire({ project: dir, queue: 'q', limit: 1 });
    holder();
    const release = await second;
    controller.abort();
    expect(queues.snapshot(dir)).toEqual([{ queue: 'q', holders: 1, waiting: 1 }]);
    release();
    (await third)();
  });

  test("a project's snapshot leaves out the other projects", async () => {
    const other = mkdtempSync(join(tmpdir(), 'queues-other-'));
    try {
      await queues.acquire({ project: other, queue: 'setup', limit: 1 });
      expect(queues.snapshot(dir)).toEqual([]);
      expect(queues.snapshot(other)).toEqual([{ queue: 'setup', holders: 1, waiting: 0 }]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test('ordinal', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '101st',
    ]);
  });
});

describe('setupWorktree postCreate', () => {
  let root: string;
  let project: string;
  let queues: CommandQueues;

  const worktree = (name: string) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const writeConfig = (config: FunnyProjectConfig) =>
    writeFileSync(join(project, '.funny.json'), JSON.stringify(config));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'setup-wt-'));
    project = join(root, 'project');
    mkdirSync(project);
    queues = createCommandQueues();
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('a third concurrent setup runs its command only after one ends', async () => {
    writeConfig({ postCreate: ['install'] });
    const started: string[] = [];
    const finish: Record<string, () => void> = {};
    const run = (_cmd: string, cwd: string) =>
      new Promise<void>((resolve) => {
        started.push(cwd);
        finish[cwd] = resolve;
      });
    const [a, b, c] = ['a', 'b', 'c'].map(worktree);
    const setups = [a, b, c].map((wt) => setupWorktree(project, wt, undefined, { queues, run }));
    await tick();
    expect(started).toEqual([a, b]);
    finish[a]();
    await tick();
    await tick();
    expect(started).toEqual([a, b, c]);
    finish[b]();
    finish[c]();
    for (const s of setups) expect((await s)._unsafeUnwrap().postCreateErrors).toEqual([]);
  });

  test('a waiting setup reports its place as a step', async () => {
    writeConfig({ postCreate: ['install'], setup: { concurrency: 1 } });
    let release!: () => void;
    const run = () => new Promise<void>((r) => (release = r));
    const first = setupWorktree(project, worktree('a'), undefined, { queues, run });
    await tick();
    const steps: string[] = [];
    const second = setupWorktree(
      project,
      worktree('b'),
      (step, label, status) => steps.push(`${step}|${label}|${status}`),
      { queues, run: async () => {} },
    );
    await tick();
    expect(steps).toEqual(['queue:install|Waiting for setup (1st in queue)|running']);
    release();
    await first;
    await second;
    expect(steps).toContain('queue:install|Waiting for setup (1st in queue)|completed');
  });

  test('a command failing once then passing leaves no error', async () => {
    writeConfig({ postCreate: ['install'], setup: { retries: 1 } });
    let calls = 0;
    const labels: string[] = [];
    const result = await setupWorktree(
      project,
      worktree('a'),
      (step, label, status) => step.startsWith('cmd:') && labels.push(`${label}|${status}`),
      {
        queues,
        run: async () => {
          calls += 1;
          if (calls === 1) throw new Error('timed out');
        },
      },
    );
    expect(result._unsafeUnwrap().postCreateErrors).toEqual([]);
    expect(result._unsafeUnwrap().attempts).toBe(2);
    expect(labels).toEqual([
      'install|running',
      'install|failed',
      'install (attempt 2/2)|running',
      'install (attempt 2/2)|completed',
    ]);
  });

  test('after the retries the last error is kept', async () => {
    writeConfig({ postCreate: ['install'], setup: { retries: 2 } });
    let calls = 0;
    const result = await setupWorktree(project, worktree('a'), undefined, {
      queues,
      run: async () => {
        calls += 1;
        throw new Error(`fail ${calls}`);
      },
    });
    expect(calls).toBe(3);
    expect(result._unsafeUnwrap().postCreateErrors).toEqual(['"install": Error: fail 3']);
  });

  test('the timeout comes from the config', async () => {
    writeConfig({ postCreate: ['install'], setup: { timeoutMs: 300_000 } });
    const timeouts: number[] = [];
    await setupWorktree(project, worktree('a'), undefined, {
      queues,
      run: async (_c, _w, timeout) => void timeouts.push(timeout),
    });
    expect(timeouts).toEqual([300_000]);
  });

  test('a cancelled setup runs nothing once its turn comes', async () => {
    writeConfig({ postCreate: ['install', 'build'] });
    const ran: string[] = [];
    const result = await setupWorktree(project, worktree('a'), undefined, {
      queues,
      isCancelled: () => true,
      run: async (cmd) => void ran.push(cmd),
    });
    expect(ran).toEqual([]);
    expect(result._unsafeUnwrap().cancelled).toBe(true);
    expect(queues.snapshot(project)).toEqual([]);
  });

  test('a command in a named queue does not wait for the setup queue', async () => {
    writeConfig({
      postCreate: [{ cmd: 'install', queue: 'install' }],
      setup: { concurrency: 1, queues: { install: 1 } },
    });
    const hold = await queues.acquire({ project, queue: 'setup', limit: 1 });
    const ran: string[] = [];
    await setupWorktree(project, worktree('a'), undefined, {
      queues,
      run: async (cmd) => void ran.push(cmd),
    });
    expect(ran).toEqual(['install']);
    hold();
  });
});

describe('setupWorktree ports', () => {
  let root: string;
  let project: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'setup-ports-'));
    project = join(root, 'project');
    mkdirSync(project);
    writeFileSync(join(project, '.env'), 'PORT=3000\n');
    writeFileSync(
      join(project, '.funny.json'),
      JSON.stringify({
        portGroups: [{ name: 'web', basePort: 41_700, envVars: ['PORT'] }],
        envFiles: ['.env'],
      }),
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('two worktrees set up at once get different ports', async () => {
    const worktrees = ['a', 'b'].map((name) => {
      const path = join(root, WORKTREE_DIR_NAME, 'project', name);
      mkdirSync(path, { recursive: true });
      return path;
    });
    // Every probe finds the port free (nothing listens yet): only the siblings'
    // `.env` files keep two worktrees apart.
    const isPortAvailable = () => new Promise<boolean>((r) => setTimeout(() => r(true), 5));
    const results = await Promise.all(
      worktrees.map((wt) => setupWorktree(project, wt, undefined, { isPortAvailable })),
    );
    const ports = results.map((r) => r._unsafeUnwrap().ports[0].port);
    expect(new Set(ports).size).toBe(2);
  });
});
