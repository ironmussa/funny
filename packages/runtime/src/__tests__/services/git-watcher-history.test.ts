// The commit graph follows the repository, not the agents: a commit made in a
// terminal, on any branch and with no thread registered, reaches its readers.

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getNativeGit, nativeRepositoryMonitorCount } from '@funny/core/git';
import type { WSEvent } from '@funny/shared';

import { startWatching, stopWatching, watchHistory } from '../../services/git-watcher-service.js';
import { shutdownManager } from '../../services/shutdown-manager.js';
import { wsBroker } from '../../services/ws-broker.js';

const TMP = resolve(tmpdir(), 'runtime-git-watcher-history-' + Date.now());
const MAIN = resolve(TMP, 'repo');
const WT = resolve(TMP, 'wt');
const PROJECT = 'p-watch-history';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

/** What `u1` is told; without `movedBranches` the runner cannot say which threads it concerns. */
function toldAbout(movedBranches?: string[], movedWorktrees: string[] = []) {
  const event: WSEvent = {
    type: 'git:refs-updated',
    threadId: '',
    data: {
      projectId: PROJECT,
      changed: ['history'],
      ...(movedBranches && { movedBranches, movedWorktrees }),
    },
  };
  return [{ userId: 'u1', event }];
}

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
  let monitorsBefore = 0;

  beforeAll(async () => {
    monitorsBefore = nativeRepositoryMonitorCount();
    mkdirSync(MAIN, { recursive: true });
    git(MAIN, 'init', '-b', 'master');
    git(MAIN, 'config', 'user.email', 'test@test.com');
    git(MAIN, 'config', 'user.name', 'Test');
    git(MAIN, 'commit', '--allow-empty', '-m', 'init');
    git(MAIN, 'worktree', 'add', '-b', 'wt', WT);
    await watchHistory(PROJECT, MAIN, 'u1');
  });

  // A graph once read is followed until the runner stops, so stop it: the native
  // monitors would outlive this file in a worker that runs others after it.
  afterAll(async () => {
    try {
      await shutdownManager.run('hard');
      expect(nativeRepositoryMonitorCount()).toBe(monitorsBefore);
    } finally {
      rmSync(TMP, { recursive: true, force: true });
    }
  });

  test('a commit with no agent running is told', async () => {
    expect(
      await sentDuring(() => git(MAIN, 'commit', '--allow-empty', '-m', 'from a terminal')),
    ).toEqual(toldAbout(['master']));
  });

  test('a commit on another branch, in a worktree, is told', async () => {
    expect(await sentDuring(() => git(WT, 'commit', '--allow-empty', '-m', 'on wt'))).toEqual(
      toldAbout(['wt'], ['wt']),
    );
  });

  test('a burst of commits is told once', async () => {
    const sent = await sentDuring(() => {
      for (let i = 0; i < 5; i++) git(MAIN, 'commit', '--allow-empty', '-m', `burst ${i}`);
    });
    expect(sent).toEqual(toldAbout(['master']));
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
    await startWatching(PROJECT, MAIN, 'thread-1', 'u1', null);
    stopWatching(PROJECT, 'thread-1');
    expect(await sentDuring(() => git(MAIN, 'branch', 'later'))).toEqual(toldAbout(['later']));
  });

  test('every branch that moved is named, a deleted one included', async () => {
    const sent = await sentDuring(() => {
      git(MAIN, 'branch', '-D', 'later');
      git(WT, 'commit', '--allow-empty', '-m', 'on wt again');
    });
    expect(sent).toEqual(toldAbout(['later', 'wt'], ['wt']));
  });

  test('a new tag concerns no branch', async () => {
    expect(await sentDuring(() => git(MAIN, 'tag', 'v1'))).toEqual(toldAbout([]));
  });

  test('a worktree that left its branch is named with the new one', async () => {
    const sent = await sentDuring(() => git(WT, 'switch', '-q', '-c', 'left'));
    expect(sent).toEqual(toldAbout(['left'], ['wt']));
  });

  test('no branch is named when a remote-tracking ref moved too', async () => {
    const sent = await sentDuring(() => {
      git(MAIN, 'commit', '--allow-empty', '-m', 'pushed');
      git(MAIN, 'update-ref', 'refs/remotes/origin/master', 'HEAD');
    });
    expect(sent).toEqual(toldAbout());
  });

  test('no branch is named when the project checkout changed branch', async () => {
    expect(await sentDuring(() => git(MAIN, 'checkout', '-q', '-b', 'other'))).toEqual(toldAbout());
  });

  test('no branch is named without an earlier ref list', async () => {
    // Its refs cannot be read when the graph is first asked for.
    const repo = resolve(TMP, 'late');
    git(TMP, 'clone', '-q', MAIN, repo);
    git(repo, 'pack-refs', '--all');
    const packed = resolve(repo, '.git', 'packed-refs');
    const refs = readFileSync(packed);
    writeFileSync(packed, 'not a ref list\n');
    const project = 'p-watch-late';
    expect(await watchHistory(project, repo, 'u2')).toBe(true);
    const sent = await sentDuring(() => {
      writeFileSync(packed, refs);
      git(repo, 'branch', 'first');
    });
    expect(sent).toEqual([
      {
        userId: 'u2',
        event: {
          type: 'git:refs-updated',
          threadId: '',
          data: { projectId: project, changed: ['history'] },
        },
      },
    ]);
  });
});
