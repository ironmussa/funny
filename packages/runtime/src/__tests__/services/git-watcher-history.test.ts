// The commit graph follows the repository, not the agents: a commit made in a
// terminal, on any branch and with no thread registered, reaches its readers.

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getNativeGit } from '@funny/core/git';
import type { WSEvent } from '@funny/shared';

import { startWatching, stopWatching, watchHistory } from '../../services/git-watcher-service.js';
import { wsBroker } from '../../services/ws-broker.js';

const TMP = resolve(tmpdir(), 'runtime-git-watcher-history-' + Date.now());
const MAIN = resolve(TMP, 'repo');
const WT = resolve(TMP, 'wt');
const PROJECT = 'p-watch-history';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

const HISTORY_CHANGED: WSEvent = {
  type: 'git:refs-updated',
  threadId: '',
  data: { projectId: PROJECT, changed: ['history'] },
};

/** The events sent while `action` ran (plus settle time). */
async function sentDuring(action: () => void) {
  const emit = spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});
  try {
    action();
    await new Promise((r) => setTimeout(r, 1200));
    return emit.mock.calls.map(([userId, event]) => ({ userId, event }));
  } finally {
    emit.mockRestore();
  }
}

describe.skipIf(!getNativeGit()?.monitorRepository)('git watcher for the commit graph', () => {
  beforeAll(async () => {
    mkdirSync(MAIN, { recursive: true });
    git(MAIN, 'init', '-b', 'master');
    git(MAIN, 'config', 'user.email', 'test@test.com');
    git(MAIN, 'config', 'user.name', 'Test');
    git(MAIN, 'commit', '--allow-empty', '-m', 'init');
    git(MAIN, 'worktree', 'add', '-b', 'wt', WT);
    await watchHistory(PROJECT, MAIN, 'u1');
  });

  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  const told = [{ userId: 'u1', event: HISTORY_CHANGED }];

  test('a commit with no agent running is told', async () => {
    expect(
      await sentDuring(() => git(MAIN, 'commit', '--allow-empty', '-m', 'from a terminal')),
    ).toEqual(told);
  });

  test('a commit on another branch, in a worktree, is told', async () => {
    expect(await sentDuring(() => git(WT, 'commit', '--allow-empty', '-m', 'on wt'))).toEqual(told);
  });

  test('a burst of commits is told once', async () => {
    const sent = await sentDuring(() => {
      for (let i = 0; i < 5; i++) git(MAIN, 'commit', '--allow-empty', '-m', `burst ${i}`);
    });
    expect(sent).toEqual(told);
  });

  test("staging a file and funny's own refs are not", async () => {
    const sent = await sentDuring(() => {
      writeFileSync(resolve(MAIN, 'a.txt'), 'a');
      git(MAIN, 'add', 'a.txt');
      git(MAIN, 'update-ref', 'refs/funny/undo/x', 'HEAD');
    });
    expect(sent).toEqual([]);
  });

  test('the end of the last thread does not stop it', async () => {
    startWatching(PROJECT, MAIN, 'thread-1', 'u1', null);
    stopWatching(PROJECT, 'thread-1');
    expect(await sentDuring(() => git(MAIN, 'branch', 'later'))).toEqual(told);
  });
});
