process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { parseShortstat, pendingStatsBase } from '../git/branch-pending-stats.js';
import { getBranchPendingStats } from '../git/index.js';
import { executeSync } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-branch-pending-stats-' + Date.now());
const repo = resolve(TMP, 'repo');

function git(args: string[]) {
  return executeSync('git', args, { cwd: repo }).stdout.trim();
}

function commitFile(file: string, lines: number) {
  writeFileSync(
    resolve(repo, file),
    Array.from({ length: lines }, (_, i) => `line ${i}`).join('\n') + '\n',
  );
  git(['add', '.']);
  git(['commit', '-m', file]);
}

beforeAll(() => {
  mkdirSync(repo, { recursive: true });
  git(['init']);
  git(['config', 'user.email', 'test@test.com']);
  git(['config', 'user.name', 'Test']);
  git(['branch', '-M', 'main']);
  commitFile('base.txt', 1);
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  // Pushed once, then two more lines-worth of commits on top.
  git(['checkout', '-b', 'pushed']);
  commitFile('pushed.txt', 5);
  git(['update-ref', 'refs/remotes/origin/pushed', 'HEAD']);
  commitFile('pending.txt', 3);

  // Never pushed: measured from the default branch.
  git(['checkout', 'main']);
  git(['checkout', '-b', 'local-only']);
  commitFile('local.txt', 4);

  // Pushed and in sync: nothing pending.
  git(['checkout', 'main']);
  git(['checkout', '-b', 'synced']);
  commitFile('synced.txt', 2);
  git(['update-ref', 'refs/remotes/origin/synced', 'HEAD']);
  git(['checkout', 'main']);
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('getBranchPendingStats', () => {
  it('measures a pushed branch from origin and a local-only one from the default branch', async () => {
    const stats = (
      await getBranchPendingStats(repo, ['pushed', 'local-only', 'synced', 'missing', '--evil'])
    )._unsafeUnwrap();
    expect(stats).toEqual([
      { branch: 'pushed', base: 'origin/pushed', filesChanged: 1, linesAdded: 3, linesDeleted: 0 },
      {
        branch: 'local-only',
        base: 'origin/main',
        filesChanged: 1,
        linesAdded: 4,
        linesDeleted: 0,
      },
    ]);
  });

  it('answers nothing for no branches', async () => {
    expect((await getBranchPendingStats(repo, []))._unsafeUnwrap()).toEqual([]);
  });
});

describe('parseShortstat', () => {
  it('reads files, insertions and deletions, any of them absent', () => {
    expect(parseShortstat(' 3 files changed, 10 insertions(+), 2 deletions(-)\n')).toEqual({
      filesChanged: 3,
      linesAdded: 10,
      linesDeleted: 2,
    });
    expect(parseShortstat(' 1 file changed, 1 deletion(-)')).toEqual({
      filesChanged: 1,
      linesAdded: 0,
      linesDeleted: 1,
    });
    expect(parseShortstat('')).toEqual({ filesChanged: 0, linesAdded: 0, linesDeleted: 0 });
  });
});

describe('pendingStatsBase', () => {
  const refs = new Set(['refs/remotes/origin/a', 'refs/heads/main']);
  it('prefers the branch on origin, then the default branch', () => {
    expect(pendingStatsBase('a', refs, 'main')).toBe('refs/remotes/origin/a');
    expect(pendingStatsBase('b', refs, 'main')).toBe('refs/heads/main');
    expect(pendingStatsBase('main', refs, 'main')).toBeNull();
    expect(pendingStatsBase('b', refs, null)).toBeNull();
  });
});
