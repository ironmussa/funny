import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  setDefaultTimeout,
  spyOn,
  test,
} from 'bun:test';
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { cleanUpRepository, executeSync } from '@funny/core/git';
import { processError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { registerAgentRunnerControl } from '../../services/agent-runner-control.js';
import { GitMaintenance } from '../../services/git-maintenance.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { buildProject, createServiceProviderFake } from '../helpers/builders.js';

const recordHistogram = mock();
mock.module('../../lib/telemetry.js', () => ({
  recordHistogram,
  metric: mock(),
  startSpan: mock(),
}));

setDefaultTimeout(30_000);

const DAY_MS = 24 * 60 * 60_000;

let root: string;
/** Paths of the projects, and folders where agents and jobs work. */
let projects: string[];
let agents: string[];
let jobs: string[];
let info: ReturnType<typeof spyOn<typeof log, 'info'>>;
let warn: ReturnType<typeof spyOn<typeof log, 'warn'>>;

const git = (cwd: string, args: string[]) => executeSync('git', args, { cwd }).stdout.trim();

const isPacked = (repo: string) =>
  readdirSync(join(repo, '.git/objects/pack')).some((name) => name.endsWith('.pack'));

/** A repository with more loose objects than `gc.auto` (git counts those whose hash starts with 17). */
function repository(name: string, gcAuto = '1'): string {
  const repo = join(root, name);
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'master']);
  let files = 0;
  for (let i = 0; files < 5; i++) {
    const content = `loose ${i}`;
    const hash = createHash('sha1').update(`blob ${content.length}\0${content}`).digest('hex');
    if (hash.startsWith('17')) writeFileSync(join(repo, `${files++}.txt`), content);
  }
  git(repo, ['add', '-A']);
  git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@e.com', 'commit', '-q', '-m', 'files']);
  git(repo, ['config', 'gc.auto', gcAuto]);
  return repo;
}

function worktreeOf(repo: string): string {
  const path = `${repo}-worktree`;
  git(repo, ['worktree', 'add', '-q', path, '-b', 'other']);
  return path;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'runtime-git-maintenance-')));
  projects = [];
  agents = [];
  jobs = [];
  recordHistogram.mockClear();
  info = spyOn(log, 'info');
  warn = spyOn(log, 'warn');
  registerAgentRunnerControl({ activeCwds: () => agents } as any);
  setServices(
    createServiceProviderFake({
      projects: {
        listProjects: async () => projects.map((path) => buildProject({ id: path, path })),
      },
      jobs: { listRunningJobs: async () => jobs.map((cwd) => ({ cwd })) as any },
    }),
  );
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
  resetServices();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('GitMaintenance', () => {
  test('packs an idle repository over its threshold and records it', async () => {
    const repo = repository('over');
    projects = [repo];

    expect((await new GitMaintenance().runPass()).isOk()).toBe(true);

    expect(isPacked(repo)).toBe(true);
    const repositoryDir = join(repo, '.git');
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith('Repository cleaned up', {
      namespace: 'git-maintenance',
      repository: repositoryDir,
      durationMs: expect.any(Number),
      result: 'success',
      stillOverThreshold: false,
    });
    expect(recordHistogram.mock.calls).toEqual([
      [
        'git.maintenance.duration_ms',
        expect.any(Number),
        { unit: 'ms', attributes: { repository: repositoryDir, result: 'success' } },
      ],
    ]);
  });

  test('leaves a repository under its threshold alone, with no record', async () => {
    const repo = repository('under', '6700');
    projects = [repo];
    await new GitMaintenance().runPass();
    expect(isPacked(repo)).toBe(false);
    expect(info).not.toHaveBeenCalled();
    expect(recordHistogram).not.toHaveBeenCalled();
  });

  test('waits while an agent works in a worktree, and cleans on a later pass', async () => {
    const repo = repository('agent');
    const idle = repository('idle');
    projects = [repo, idle];
    agents = [worktreeOf(repo)];
    const maintenance = new GitMaintenance();

    await maintenance.runPass();
    expect(isPacked(repo)).toBe(false);
    expect(isPacked(idle)).toBe(true);

    agents = [];
    await maintenance.runPass();
    expect(isPacked(repo)).toBe(true);
  });

  test('waits while a command runs in a folder of a worktree, and cleans on a later pass', async () => {
    const repo = repository('command');
    const folder = join(worktreeOf(repo), 'src');
    mkdirSync(folder);
    projects = [repo];
    jobs = [folder];
    const maintenance = new GitMaintenance();

    await maintenance.runPass();
    expect(isPacked(repo)).toBe(false);

    jobs = [];
    await maintenance.runPass();
    expect(isPacked(repo)).toBe(true);
  });

  test('checks each repository right before its cleanup', async () => {
    const first = repository('first');
    const second = repository('second');
    projects = [first, second];
    const cleaned: string[] = [];
    await new GitMaintenance({
      cleanUp: (cwd) => {
        cleaned.push(cwd);
        // An agent starts in the second one while the first is cleaned.
        agents = [second];
        return okAsync({ cleaned: true, stillOverThreshold: false });
      },
    }).runPass();
    expect(cleaned).toEqual([first]);
  });

  test('cleans a repository once for all its worktrees, one repository at a time', async () => {
    const repo = repository('shared');
    const other = repository('other');
    projects = [repo, worktreeOf(repo), other];
    const cleaned: string[] = [];
    let atWork = 0;
    let most = 0;
    const maintenance = new GitMaintenance({
      cleanUp: (cwd) => {
        cleaned.push(cwd);
        most = Math.max(most, ++atWork);
        return ResultAsync.fromSafePromise(Bun.sleep(20)).map(() => {
          atWork--;
          return { cleaned: true, stillOverThreshold: false };
        });
      },
    });
    // A second call joins the pass at work.
    await Promise.all([maintenance.runPass(), maintenance.runPass()]);
    expect(cleaned).toEqual([repo, other]);
    expect(most).toBe(1);
  });

  test('records a failed cleanup, goes on, and leaves that repository alone for a day', async () => {
    const broken = repository('broken');
    const healthy = repository('healthy');
    projects = [broken, healthy];
    const tried: string[] = [];
    let now = 1_000_000;
    const maintenance = new GitMaintenance({
      now: () => now,
      cleanUp: (cwd, options) => {
        tried.push(cwd);
        if (cwd === broken) return errAsync(processError('disk full', 128, 'disk full'));
        return cleanUpRepository(cwd, options);
      },
    });

    expect((await maintenance.runPass()).isOk()).toBe(true);
    expect(isPacked(healthy)).toBe(true);
    expect(warn).toHaveBeenCalledWith('Repository cleanup failed', {
      namespace: 'git-maintenance',
      repository: join(broken, '.git'),
      durationMs: 0,
      result: 'failure',
      error: 'disk full',
    });
    expect(recordHistogram).toHaveBeenCalledWith('git.maintenance.duration_ms', 0, {
      unit: 'ms',
      attributes: { repository: join(broken, '.git'), result: 'failure' },
    });

    now += DAY_MS - 1;
    await maintenance.runPass();
    expect(tried).toEqual([broken, healthy, healthy]);
    now += 1;
    await maintenance.runPass();
    expect(tried).toEqual([broken, healthy, healthy, broken, healthy]);
  });

  test('cleans nothing when it cannot tell which commands run', async () => {
    const repo = repository('unknown');
    projects = [repo];
    const pass = await new GitMaintenance({
      commandCwds: async () => {
        throw new Error('server away');
      },
    }).runPass();
    expect(pass._unsafeUnwrapErr().message).toBe('server away');
    expect(isPacked(repo)).toBe(false);
  });

  test('a shutdown ends the pass before the next repository', async () => {
    projects = [repository('one'), repository('two')];
    const shutdown = new AbortController();
    const cleaned: string[] = [];
    await new GitMaintenance({
      cleanUp: (cwd) => {
        cleaned.push(cwd);
        shutdown.abort();
        return okAsync({ cleaned: true, stillOverThreshold: false });
      },
    }).runPass(shutdown.signal);
    expect(cleaned).toEqual([projects[0]]);
  });
});
