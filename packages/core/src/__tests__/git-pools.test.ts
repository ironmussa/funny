import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { fetchRemote } from '../git/branch.js';
import { evidenceGit } from '../git/evidence-git.js';
import {
  executeSync,
  forgetGitWriteGeneration,
  getGitWriteGeneration,
  gitNetwork,
  gitWrite,
} from '../git/process.js';

// The slow commands below sleep for seconds (wide margins against a loaded
// machine), and more of them than the network pool holds wait their turn.
setDefaultTimeout(60_000);

const TMP = resolve(tmpdir(), 'core-git-pools-' + process.pid + '-' + Date.now());
const LOG = resolve(TMP, 'order.log');

/** A git command that sleeps, then appends `label` to the shared order log. */
function slow(label: string, seconds: number): string[] {
  return ['-c', `alias.mark=!sleep ${seconds} && echo ${label} >> '${LOG}'`, 'mark'];
}

function order(): string[] {
  return readFileSync(LOG, 'utf8').trim().split('\n');
}

function repo(name: string): string {
  const path = resolve(TMP, name);
  mkdirSync(path, { recursive: true });
  executeSync('git', ['init', '-q', '-b', 'master'], { cwd: path });
  return path;
}

describe('git process pools', () => {
  beforeEach(() => {
    mkdirSync(TMP, { recursive: true });
    writeFileSync(LOG, '');
  });
  afterEach(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  test('slow network commands do not hold up local writes', async () => {
    const a = repo('a');
    // Fill every network slot (and more) with slow "pushes": slow enough that
    // starting the write on a loaded machine still finishes first.
    const network = Array.from({ length: 5 }, (_, i) => gitNetwork(slow(`net${i}`, 3), { cwd: a }));
    await gitWrite(slow('write', 0), { cwd: repo('b') });
    await Promise.all(network);

    expect(order()[0]).toBe('write');
  });

  test('local writes in one directory run one at a time, in order', async () => {
    const a = repo('a');
    await Promise.all([
      gitWrite(slow('first', 0.4), { cwd: a }),
      gitWrite(slow('second', 0), { cwd: a }),
    ]);
    expect(order()).toEqual(['first', 'second']);
  });

  test('writes in different directories still run in parallel', async () => {
    await Promise.all([
      gitWrite(slow('slow', 2), { cwd: repo('a') }),
      gitWrite(slow('fast', 0), { cwd: repo('b') }),
    ]);
    expect(order()).toEqual(['fast', 'slow']);
  });

  test('worktree commands are not queued behind the main checkout', async () => {
    const a = repo('a');
    await Promise.all([
      gitWrite(slow('checkout', 2), { cwd: a }),
      gitWrite(['worktree', 'list'], { cwd: a }).then(() =>
        writeFileSync(LOG, `${readFileSync(LOG, 'utf8')}worktree\n`),
      ),
    ]);
    expect(order()).toEqual(['worktree', 'checkout']);
  });

  test('a failed write does not block the next write in that directory', async () => {
    const a = repo('a');
    const failing = gitWrite(['not-a-git-command'], { cwd: a });
    const next = gitWrite(slow('after', 0), { cwd: a });
    await expect(failing).rejects.toThrow();
    await next;
    expect(order()).toEqual(['after']);
  });

  test('network commands bump the write generation like local writes', async () => {
    const before = getGitWriteGeneration();
    await gitNetwork(['--version']);
    expect(getGitWriteGeneration()).toBeGreaterThan(before);
  });

  test('a write only bumps the generation of its own directory', async () => {
    const a = repo('a');
    const b = repo('b');
    const beforeA = getGitWriteGeneration(a);
    const beforeB = getGitWriteGeneration(b);
    await gitWrite(['config', 'user.name', 'x'], { cwd: a });
    expect(getGitWriteGeneration(a)).toBeGreaterThan(beforeA);
    expect(getGitWriteGeneration(b)).toBe(beforeB);
  });

  test('forgetting a removed directory keeps every generation monotonic', async () => {
    const a = repo('a');
    const b = repo('b');
    await gitWrite(['config', 'user.name', 'x'], { cwd: a });
    const beforeA = getGitWriteGeneration(a);
    const beforeB = getGitWriteGeneration(b);
    const beforeAll = getGitWriteGeneration();
    forgetGitWriteGeneration(a);
    expect(getGitWriteGeneration(a)).toBeGreaterThan(beforeA);
    expect(getGitWriteGeneration(b)).toBeGreaterThan(beforeB);
    expect(getGitWriteGeneration()).toBeGreaterThan(beforeAll);
  });

  test('a write without a directory bumps every directory', async () => {
    const a = repo('a');
    const before = getGitWriteGeneration(a);
    await gitNetwork(['--version']);
    expect(getGitWriteGeneration(a)).toBeGreaterThan(before);
  });

  test('a fetch does not bump the write generation', async () => {
    const remote = repo('fetch-remote');
    const local = repo('fetch-local');
    executeSync('git', ['remote', 'add', 'origin', remote], { cwd: local });
    const before = getGitWriteGeneration(local);
    await gitNetwork(['fetch', '--quiet', 'origin'], { cwd: local, reject: false });
    expect(getGitWriteGeneration(local)).toBe(before);
  });

  test('an unauthenticated fetch reports success even though it prints nothing', async () => {
    const remote = repo('remote');
    executeSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], {
      cwd: remote,
      env: {
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    });
    const local = repo('local');
    executeSync('git', ['remote', 'add', 'origin', remote], { cwd: local });

    const result = await fetchRemote(local);
    expect(result.isOk() && result.value).toBe(true);
  });

  /**
   * A clone source with a commit to fetch, and a repository over git's
   * threshold for automatic maintenance: `gc.auto`, or in newer versions of git,
   * which repack geometrically instead, `maintenance.geometric-repack.auto`.
   * Git estimates its loose objects from those whose hash starts with 17, so
   * every file here is one of them. The maintenance runs in the foreground, so
   * it is over when the fetch that started it returns.
   */
  function repositoryOverItsMaintenanceThreshold(): string {
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
    const commitAll = (cwd: string) => {
      executeSync('git', ['add', '-A'], { cwd });
      executeSync('git', [...identity, 'commit', '-q', '-m', 'files'], { cwd });
    };
    const remote = repo('gc-remote');
    writeFileSync(resolve(remote, 'new.txt'), 'new on the remote');
    commitAll(remote);

    const local = repo('gc-local');
    executeSync('git', ['remote', 'add', 'origin', remote], { cwd: local });
    let files = 0;
    for (let i = 0; files < 5; i++) {
      const content = `loose ${i}`;
      const hash = createHash('sha1').update(`blob ${content.length}\0${content}`).digest('hex');
      if (!hash.startsWith('17')) continue;
      writeFileSync(resolve(local, `${files++}.txt`), content);
    }
    commitAll(local);
    executeSync('git', ['config', 'gc.auto', '1'], { cwd: local });
    executeSync('git', ['config', 'maintenance.geometric-repack.auto', '1'], { cwd: local });
    executeSync('git', ['config', 'gc.autoDetach', 'false'], { cwd: local });
    return local;
  }

  const packs = (cwd: string) =>
    readdirSync(resolve(cwd, '.git/objects/pack')).filter((name) => name.endsWith('.pack'));

  const fetchedCommit = (cwd: string) =>
    executeSync('git', ['rev-parse', '--verify', 'origin/master'], { cwd }).stdout.trim();

  test('a plain fetch starts maintenance in a repository over its threshold', () => {
    const local = repositoryOverItsMaintenanceThreshold();
    execFileSync('git', ['fetch', '-q', 'origin'], { cwd: local, stdio: 'ignore' });
    expect(fetchedCommit(local)).toMatch(/^[0-9a-f]{40}$/);
    expect(packs(local).length).toBeGreaterThan(0);
  });

  test.each([
    ['fetchRemote', (cwd: string) => fetchRemote(cwd)],
    [
      'fetchRemote with a token',
      (cwd: string) => fetchRemote(cwd, { githubToken: 'not-a-real-token' }),
    ],
    ['gitNetwork', (cwd: string) => gitNetwork(['fetch', 'origin'], { cwd })],
    ['gitWrite', (cwd: string) => gitWrite(['fetch', 'origin'], { cwd })],
    ['evidenceGit', (cwd: string) => evidenceGit.network(['fetch', 'origin'], { cwd })],
  ])("funny's fetch starts no maintenance in that repository (%s)", async (_name, fetch) => {
    const local = repositoryOverItsMaintenanceThreshold();
    await fetch(local);
    expect(fetchedCommit(local)).toMatch(/^[0-9a-f]{40}$/);
    expect(packs(local)).toEqual([]);
  });

  test('a failed fetch reports the command as the caller wrote it', async () => {
    const failed = await gitNetwork(['fetch', 'nowhere'], { cwd: repo('no-remote') }).catch(
      (error) => error,
    );
    expect(failed.command).toBe('git fetch nowhere');
  });
});
