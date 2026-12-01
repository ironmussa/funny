/**
 * `funny_move_to_worktree` carries the thread's own uncommitted edits into its
 * new worktree, against a real repository and a real `git worktree add`: only
 * the files the thread's edit tools wrote, only unstaged changes, all or none.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { revertFiles } from '@funny/core/git';

import {
  carryThreadChanges,
  threadEditedPaths,
} from '../../services/thread-service/carry-changes.js';

function edit(name: string, filePath: string) {
  return { name, input: JSON.stringify({ file_path: filePath }) };
}

describe('threadEditedPaths', () => {
  const root = join(tmpdir(), 'carry-root');

  test('keeps the files edit tools wrote inside the checkout, once, sorted', () => {
    const paths = threadEditedPaths(
      [
        { toolCalls: [edit('Edit', join(root, 'src', 'b.ts')), edit('Read', join(root, 'r.ts'))] },
        { toolCalls: [edit('Write', join(root, 'a.ts')), edit('Edit', join(root, 'src', 'b.ts'))] },
        {
          toolCalls: [
            { name: 'NotebookEdit', input: JSON.stringify({ notebook_path: 'n.ipynb' }) },
          ],
        },
        { toolCalls: null },
      ],
      root,
    );
    expect(paths).toEqual(['a.ts', 'n.ipynb', 'src/b.ts']);
  });

  test('ignores paths outside the checkout and Bash commands', () => {
    const paths = threadEditedPaths(
      [
        {
          toolCalls: [
            edit('Write', join(tmpdir(), 'elsewhere.ts')),
            edit('Edit', join(root, '..', 'sibling', 'x.ts')),
            { name: 'Bash', input: JSON.stringify({ command: 'echo hi > c.ts' }) },
          ],
        },
      ],
      root,
    );
    expect(paths).toEqual([]);
  });
});

describe('carryThreadChanges', () => {
  let repo: string;
  let worktree: string;
  const discarded: string[][] = [];

  const git = (cmd: string, cwd = repo) => execSync(`git ${cmd}`, { cwd }).toString();
  const write = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);
  const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf-8');

  const discard = async (paths: string[]) => {
    discarded.push(paths);
    const result = await revertFiles(repo, paths);
    return result.isErr() ? result.error.message : null;
  };

  beforeEach(() => {
    discarded.length = 0;
    repo = mkdtempSync(join(tmpdir(), 'carry-changes-test-'));
    git('init -q');
    git('config user.email test@example.com');
    git('config user.name test');
    git('config core.autocrlf false');
    for (const file of ['edited.ts', 'staged.ts', 'other.ts', 'conflict.ts']) {
      write(repo, file, `${file} v1\n`);
    }
    git('add -A');
    git('commit -q -m init');
    worktree = `${repo}-wt`;
    git(`worktree add -q -b thread/move ${worktree}`);
  });

  afterEach(() => {
    rmSync(worktree, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  test('carries a modified and a new file, leaves a staged one, never touches the rest', async () => {
    write(repo, 'edited.ts', 'edited.ts v2\n');
    write(repo, 'new.ts', 'brand new\n');
    write(repo, 'staged.ts', 'staged.ts v2\n');
    git('add staged.ts');
    write(repo, 'other.ts', 'the user changed this\n');

    const outcome = await carryThreadChanges({
      projectPath: repo,
      worktreePath: worktree,
      paths: ['edited.ts', 'new.ts', 'staged.ts'],
      discard,
    });

    expect(outcome.carried.sort()).toEqual(['edited.ts', 'new.ts']);
    expect(outcome.left).toEqual([{ path: 'staged.ts', reason: 'it has staged changes' }]);
    // The worktree has the thread's edits…
    expect(read(worktree, 'edited.ts')).toBe('edited.ts v2\n');
    expect(read(worktree, 'new.ts')).toBe('brand new\n');
    expect(read(worktree, 'staged.ts')).toBe('staged.ts v1\n');
    // …and the checkout no longer does, except what was not carried.
    expect(read(repo, 'edited.ts')).toBe('edited.ts v1\n');
    expect(existsSync(join(repo, 'new.ts'))).toBe(false);
    expect(read(repo, 'staged.ts')).toBe('staged.ts v2\n');
    expect(read(repo, 'other.ts')).toBe('the user changed this\n');
    expect(read(worktree, 'other.ts')).toBe('other.ts v1\n');
  });

  test('a clean file the thread edited (already committed) carries nothing', async () => {
    const outcome = await carryThreadChanges({
      projectPath: repo,
      worktreePath: worktree,
      paths: ['edited.ts'],
      discard,
    });
    expect(outcome).toEqual({ carried: [], left: [] });
    expect(discarded).toEqual([]);
  });

  test('when the worktree does not take the patch, nothing is discarded', async () => {
    write(worktree, 'conflict.ts', 'the worktree differs\n');
    write(repo, 'conflict.ts', 'conflict.ts v2\n');
    write(repo, 'edited.ts', 'edited.ts v2\n');

    const outcome = await carryThreadChanges({
      projectPath: repo,
      worktreePath: worktree,
      paths: ['conflict.ts', 'edited.ts'],
      discard,
    });

    expect(outcome.carried).toEqual([]);
    expect(outcome.left.map((file) => file.path).sort()).toEqual(['conflict.ts', 'edited.ts']);
    expect(outcome.left[0].reason).toContain('did not take the patch');
    expect(discarded).toEqual([]);
    // All or none: neither file changed in the worktree, both still changed in the checkout.
    expect(read(worktree, 'edited.ts')).toBe('edited.ts v1\n');
    expect(read(repo, 'conflict.ts')).toBe('conflict.ts v2\n');
    expect(read(repo, 'edited.ts')).toBe('edited.ts v2\n');
  });

  test('a failed discard reports the files as still in the checkout', async () => {
    write(repo, 'edited.ts', 'edited.ts v2\n');

    const outcome = await carryThreadChanges({
      projectPath: repo,
      worktreePath: worktree,
      paths: ['edited.ts'],
      discard: async () => 'snapshot failed',
    });

    expect(outcome.carried).toEqual([]);
    expect(outcome.left).toEqual([
      {
        path: 'edited.ts',
        reason: 'copied to the worktree but still changed in the checkout (snapshot failed)',
      },
    ]);
  });
});
