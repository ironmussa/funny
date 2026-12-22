// The fs.watch fallback, used by a native binary without the repository
// monitor. Git replaces `index` and `HEAD` by renaming a lock file over them;
// a watch on the file itself stops at the first replacement on Linux, so the
// fallback watches directories. Needs @funny/native-git for the fingerprints;
// the monitor alone is removed for this file.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getNativeGit } from '@funny/core/git';

import { startWatching, stopWatching } from '../../services/git-watcher-service.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { threadEventBus } from '../../services/thread-event-bus.js';
import { buildThreadRecord, createServiceProviderFake } from '../helpers/builders.js';

const native = getNativeGit();
const TMP = resolve(tmpdir(), 'runtime-git-watcher-fallback-' + Date.now());
const MAIN = resolve(TMP, 'repo');
const WT = resolve(TMP, 'wt');
const PROJECT = 'p-watch-fallback';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

async function changedDuring(action: () => void): Promise<string[]> {
  const seen = new Set<string>();
  const listener = (event: { threadId: string }) => seen.add(event.threadId);
  threadEventBus.on('git:changed', listener);
  try {
    action();
    await new Promise((r) => setTimeout(r, 1000));
  } finally {
    threadEventBus.off('git:changed', listener);
  }
  return [...seen].sort();
}

function stage(cwd: string, name: string): () => void {
  return () => {
    writeFileSync(resolve(cwd, name), name);
    git(cwd, 'add', name);
  };
}

describe.skipIf(native === null)('git watcher fs.watch fallback', () => {
  const monitor = native?.monitorRepository;

  beforeAll(() => {
    native!.monitorRepository = undefined;
    mkdirSync(MAIN, { recursive: true });
    git(MAIN, 'init', '-b', 'master');
    git(MAIN, 'config', 'user.email', 'test@test.com');
    git(MAIN, 'config', 'user.name', 'Test');
    git(MAIN, 'commit', '--allow-empty', '-m', 'init');
    git(MAIN, 'worktree', 'add', '-b', 'wt', WT);

    resetServices();
    setServices(
      createServiceProviderFake({
        threads: { getThread: async () => buildThreadRecord({ baseBranch: 'master' }) },
      }),
    );
    startWatching(PROJECT, MAIN, 'thread-main', 'u1', null);
    startWatching(PROJECT, MAIN, 'thread-wt', 'u1', WT);
  });

  afterAll(() => {
    stopWatching(PROJECT, 'thread-main');
    stopWatching(PROJECT, 'thread-wt');
    native!.monitorRepository = monitor;
    resetServices();
    rmSync(TMP, { recursive: true, force: true });
  });

  test('staging in the project notifies its thread every time', async () => {
    // The first change seeds the fingerprints and notifies every thread.
    expect(await changedDuring(stage(MAIN, 'seed.txt'))).toEqual(['thread-main', 'thread-wt']);
    expect(await changedDuring(stage(MAIN, 'two.txt'))).toEqual(['thread-main']);
    expect(await changedDuring(stage(MAIN, 'three.txt'))).toEqual(['thread-main']);
  });

  test('switching the branch of the project notifies its thread every time', async () => {
    expect(await changedDuring(() => git(MAIN, 'checkout', '-q', '-b', 'other'))).toEqual([
      'thread-main',
    ]);
    expect(await changedDuring(() => git(MAIN, 'checkout', '-q', 'master'))).toEqual([
      'thread-main',
    ]);
  });

  test('staging in a linked worktree notifies its thread every time', async () => {
    expect(await changedDuring(stage(WT, 'one.txt'))).toEqual(['thread-wt']);
    expect(await changedDuring(stage(WT, 'two.txt'))).toEqual(['thread-wt']);
  });
});
