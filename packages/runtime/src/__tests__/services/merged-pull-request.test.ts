import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitRead, gitWrite, type BranchPRInfo } from '@funny/core/git';

import { isMergedByPullRequest } from '../../services/merged-pull-request.js';

describe('a branch merged by its pull request', () => {
  let repo: string;
  const git = (...args: string[]) => gitWrite(args, { cwd: repo });
  const commitFile = async (name: string) => {
    writeFileSync(join(repo, name), name);
    await git('add', name);
    await git('commit', '-q', '-m', name);
    return (await gitRead(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
  };
  const merged = (pr: Partial<BranchPRInfo>) =>
    isMergedByPullRequest(
      { projectPath: repo, branch: 'feature', defaultBranch: 'main' },
      undefined,
      async () => ({
        prNumber: 1,
        prUrl: 'https://github.com/o/r/pull/1',
        prState: 'MERGED',
        baseBranch: 'main',
        ...pr,
      }),
    );

  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'merged-pr-'));
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await commitFile('base');
    await git('checkout', '-q', '-b', 'feature');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test('holds for the commit that was merged, and for one behind it', async () => {
    const first = await commitFile('one');
    expect(await merged({ headSha: first })).toBe(true);
    const second = await commitFile('two');
    await git('reset', '-q', '--hard', first);
    expect(await merged({ headSha: second })).toBe(true);
  });

  test('does not hold for commits made after the merge', async () => {
    const mergedSha = await commitFile('one');
    await commitFile('two');
    expect(await merged({ headSha: mergedSha })).toBe(false);
  });

  test("does not hold for a fork's pull request from a branch of the same name", async () => {
    await commitFile('one');
    expect(await merged({ headSha: 'a'.repeat(40) })).toBe(false);
  });

  test('does not hold for a pull request into another branch, or without its commit', async () => {
    const sha = await commitFile('one');
    expect(await merged({ headSha: sha, baseBranch: 'lane' })).toBe(false);
    expect(await merged({})).toBe(false);
    expect(await merged({ headSha: sha, prState: 'OPEN' })).toBe(false);
  });

  test('holds when the default branch has the squashed change', async () => {
    await commitFile('one');
    await git('checkout', '-q', 'main');
    await git('merge', '-q', '--squash', 'feature');
    await git('commit', '-q', '-m', 'squash');
    expect(await merged({ headSha: 'a'.repeat(40) })).toBe(true);
  });
});
