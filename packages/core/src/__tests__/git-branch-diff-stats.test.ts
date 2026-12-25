import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { parseShortstat } from '../git/branch-diff-stats.js';
import { getBranchDiffStats } from '../git/index.js';
import { executeSync } from '../git/process.js';

const TMP = mkdtempSync(resolve(tmpdir(), 'core-branch-diff-stats-'));
const repo = resolve(TMP, 'repo');
const tips = { origin: '', main: '', feat: '', merged: '' };

function git(...args: string[]) {
  return executeSync('git', args, { cwd: repo }).stdout.trim();
}

function commit(file: string, content: string): string {
  writeFileSync(resolve(repo, file), content);
  git('add', '.');
  git('commit', '-m', file);
  return git('rev-parse', 'HEAD');
}

async function statsOf(...asked: string[]) {
  return (await getBranchDiffStats(repo, asked))._unsafeUnwrap();
}

beforeAll(() => {
  mkdirSync(repo);
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@test.com');
  git('config', 'user.name', 'Test');
  tips.merged = commit('base.txt', 'one\ntwo\n');
  tips.origin = commit('pushed.txt', 'pushed\n');
  git('update-ref', 'refs/remotes/origin/main', tips.origin);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  // On the local main only, and the branch starts after it.
  commit('unpushed.txt', 'a\nb\nc\nd\n');
  git('checkout', '-b', 'feat');
  commit('new.txt', 'x\ny\nz\n');
  tips.feat = commit('base.txt', 'one\n');
  // The base moves on after the fork: its changes are not the branch's.
  git('checkout', 'main');
  tips.main = commit('later.txt', 'later\n');
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('getBranchDiffStats', () => {
  it('counts what a branch changes since its fork, not what the base got before or after', async () => {
    expect(await statsOf(tips.feat)).toEqual([
      { tip: tips.feat, filesChanged: 2, linesAdded: 3, linesDeleted: 1 },
    ]);
  });

  it('leaves out the default branch, here and on origin, and what it already contains', async () => {
    expect(await statsOf(tips.main, tips.origin, tips.merged)).toEqual([]);
  });

  it('leaves out an unknown commit and one git would read as an option', async () => {
    const stats = await statsOf('0'.repeat(39) + '1', '--output=/tmp/x', tips.feat, tips.feat);
    expect(stats.map((entry) => entry.tip)).toEqual([tips.feat]);
  });
});

describe('parseShortstat', () => {
  it('reads one-sided and empty totals', () => {
    expect(parseShortstat(' 1 file changed, 1 deletion(-)\n')).toEqual({
      filesChanged: 1,
      linesAdded: 0,
      linesDeleted: 1,
    });
    expect(parseShortstat('')).toEqual({ filesChanged: 0, linesAdded: 0, linesDeleted: 0 });
  });
});
