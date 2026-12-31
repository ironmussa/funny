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
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { cleanUpRepository, executeSync } from '@funny/core/git';
import { processError } from '@funny/shared/errors';
import { waitFor } from '@funny/test-kit';
import { WITHOUT_MAINTENANCE, writeFilesOverGcThreshold } from '@funny/test-kit/git-objects';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { registerAgentRunnerControl } from '../../services/agent-runner-control.js';
import { runThreadCheck } from '../../services/automation-checks.js';
import { startCommand, stopCommand } from '../../services/command-runner.js';
import { cancelFactoryStep, startFactoryStep } from '../../services/factory-steps.js';
import { GitMaintenance, startGitMaintenance } from '../../services/git-maintenance.js';
import { startProofJob } from '../../services/regression-proof.js';
import { noteSessionActive, noteSessionEnded } from '../../services/server-session.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { executeShellEscape } from '../../services/thread-service/shell-escape.js';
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

/** A repository with more loose objects than `gc.auto`. */
function repository(name: string, gcAuto = '1'): string {
  const repo = join(root, name);
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'master']);
  writeFilesOverGcThreshold(repo);
  git(repo, ['add', '-A']);
  git(repo, [
    ...WITHOUT_MAINTENANCE,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@e.com',
    'commit',
    '-q',
    '-m',
    'files',
  ]);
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

  /** Work that runs in `cwd` until its `end` is called, which answers once it is over. */
  type Work = (cwd: string) => Promise<{ end: () => Promise<unknown> }>;
  /** A command that says it started, then runs until `go` is there. */
  const untilGo = (cwd: string) =>
    `touch '${cwd}/started'; until [ -e '${cwd}/go' ]; do sleep 0.05; done`;
  const started = (cwd: string) =>
    waitFor(() => expect(existsSync(join(cwd, 'started'))).toBe(true), { timeout: 10_000 });
  const letGo = (cwd: string) => writeFileSync(join(cwd, 'go'), '');

  const works: Array<[string, Work]> = [
    [
      'a startup command',
      async (cwd) => {
        (await startCommand('dev', untilGo(cwd), cwd, 'p1', 'Dev'))._unsafeUnwrap();
        await started(cwd);
        return { end: () => stopCommand('dev') };
      },
    ],
    [
      'a factory step',
      async (cwd) => {
        const step = startFactoryStep('t1', cwd, {
          kind: 'command',
          command: untilGo(cwd),
          timeoutMs: 20_000,
        });
        await started(cwd);
        return {
          end: async () => {
            letGo(cwd);
            await waitFor(() => expect(step.state).toBe('done'), { timeout: 10_000 });
            cancelFactoryStep('t1', step.id);
          },
        };
      },
    ],
    [
      'a shell escape',
      async (cwd) => {
        const escape = executeShellEscape(untilGo(cwd), cwd);
        await started(cwd);
        return {
          end: () => {
            letGo(cwd);
            return escape;
          },
        };
      },
    ],
    [
      "an automation's check",
      async (cwd) => {
        const check = runThreadCheck(
          {
            projectPath: cwd,
            check: { command: untilGo(cwd), timeout_minutes: 1, findings_exit_codes: [0] },
            workspace: { path: cwd, branch: 'other' },
          },
          new AbortController().signal,
        );
        await started(cwd);
        return {
          end: () => {
            letGo(cwd);
            return check;
          },
        };
      },
    ],
    [
      'a regression proof',
      async (cwd) => {
        // Its first command is a fetch, held here at the remote's side: a proof
        // left to itself can end before the pass looks.
        git(cwd, ['remote', 'add', 'origin', cwd]);
        git(cwd, ['config', 'remote.origin.uploadpack', `${untilGo(cwd)}; git-upload-pack`]);
        const proof = startProofJob('t1', cwd, {
          headSha: 'a'.repeat(40),
          defaultBranch: 'master',
          rules: [],
          supportGlobs: [],
          timeoutMs: 20_000,
        });
        await started(cwd);
        return {
          end: () => {
            letGo(cwd);
            return waitFor(() => expect(proof.state).toBe('done'), { timeout: 10_000 });
          },
        };
      },
    ],
  ];

  test.skipIf(process.platform === 'win32').each(works)(
    'waits while %s runs in a worktree, and cleans on a later pass',
    async (_name, start) => {
      const repo = repository('work');
      projects = [repo];
      const work = await start(worktreeOf(repo));
      const maintenance = new GitMaintenance();

      await maintenance.runPass();
      expect(isPacked(repo)).toBe(false);

      await work.end();
      await maintenance.runPass();
      expect(isPacked(repo)).toBe(true);
    },
  );

  test("leaves the owner's path of a shared project alone until a folder is chosen", async () => {
    const ownersPath = repository('owners');
    const chosen = repository('chosen');
    const shared = { ...buildProject({ id: 'shared', path: ownersPath }), memberRole: 'member' };
    const listProjects = mock(async () => [{ ...shared, localPath: undefined }]);
    resetServices();
    setServices(createServiceProviderFake({ projects: { listProjects } }));
    await new GitMaintenance().runPass();
    expect(isPacked(ownersPath)).toBe(false);

    listProjects.mockResolvedValue([{ ...shared, localPath: chosen }] as never);
    await new GitMaintenance().runPass();
    expect(isPacked(ownersPath)).toBe(false);
    expect(isPacked(chosen)).toBe(true);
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

  test('cleans nothing when it cannot tell which jobs run', async () => {
    const repo = repository('unknown');
    projects = [repo];
    const pass = await new GitMaintenance({
      jobCwds: async () => {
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

describe('startGitMaintenance', () => {
  afterEach(() => noteSessionEnded());

  test('runs passes only with a server session, and its stop ends the one at work', async () => {
    const signals: AbortSignal[] = [];
    let ended = false;
    const runPass = (signal?: AbortSignal) => {
      signals.push(signal!);
      const cut = new Promise<void>((resolve) => {
        signal!.addEventListener('abort', () => setTimeout(resolve, 50));
      });
      return ResultAsync.fromSafePromise(cut.then(() => void (ended = true)));
    };
    const stop = startGitMaintenance({ runPass }, 10);
    try {
      await Bun.sleep(100);
      expect(signals).toEqual([]);

      noteSessionActive();
      await waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]!.aborted).toBe(false);
    } finally {
      await stop();
    }
    expect(signals[0]!.aborted).toBe(true);
    expect(ended).toBe(true);
    await Bun.sleep(50);
    expect(signals).toHaveLength(1);
  });
});
