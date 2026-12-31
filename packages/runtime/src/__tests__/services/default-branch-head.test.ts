/** The head of the remote's default branch, on real repositories. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defaultBranchHead } from '../../services/default-branch-head.js';

let root: string;

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  const run = Bun.spawnSync(['git', ...identity, ...args], { cwd });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.toString().trim();
}

const at = (name: string) => join(root, name);

/** Commit in the other clone and push: the member's checkout is behind. */
function pushFromElsewhere(name: string): string {
  writeFileSync(join(at('other'), name), name);
  git(at('other'), 'add', '-A');
  git(at('other'), 'commit', '-qm', name);
  git(at('other'), 'push', '-q', 'origin', 'HEAD:main');
  return git(at('other'), 'rev-parse', 'HEAD');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'funny-default-head-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(root, 'clone', '-q', 'origin.git', 'other');
  pushFromElsewhere('first');
  git(root, 'clone', '-q', 'origin.git', 'repo');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('defaultBranchHead', () => {
  test('automations that start at the same minute all get the head the remote has now', async () => {
    // Without sharing, git refuses the fetches that lose: "cannot lock ref".
    for (const name of ['a', 'b', 'c']) {
      const commit = pushFromElsewhere(name);
      const heads = await Promise.all(
        Array.from({ length: 6 }, () => defaultBranchHead(at('repo'))),
      );
      expect(heads.map((head) => head.unwrapOr(null))).toEqual(
        Array.from({ length: 6 }, () => ({ branch: 'main', commit })),
      );
    }
  });

  test('a remote that does not answer is an error, not the head fetched before', async () => {
    rmSync(at('origin.git'), { recursive: true });
    const head = await defaultBranchHead(at('repo'));
    // With what git said, which is the only trace of a failure that passed.
    expect(head._unsafeUnwrapErr()).toMatch(/^the repository could not be fetched: fatal: .+/);
  });

  test('the reason carries no credentials of the remote address', async () => {
    git(at('repo'), 'remote', 'set-url', 'origin', 'http://me:s3cret@127.0.0.1:1/r.git');
    const reason = (await defaultBranchHead(at('repo')))._unsafeUnwrapErr();
    expect(reason).toContain('127.0.0.1');
    expect(reason).not.toContain('s3cret');
  });
});
