import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { canCreateSymlinks } from '@funny/test-kit';

import { resolveInCheckout } from '../git/checkout-path.js';
import { setupWorktree } from '../ports/index.js';

describe.skipIf(!canCreateSymlinks())('writes into a checkout whose branch tracks links', () => {
  let root: string;
  let project: string;
  let worktree: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'checkout-path-'));
    [project, worktree, outside] = ['project', 'worktree', 'outside'].map((name) => {
      const dir = join(root, name);
      mkdirSync(dir);
      return dir;
    });
    writeFileSync(join(outside, 'victim'), 'original');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('a link that leaves the checkout is refused, at the file and above it', () => {
    symlinkSync(join(outside, 'victim'), join(worktree, '.env'));
    symlinkSync(join(outside, 'new'), join(worktree, 'dangling'));
    symlinkSync(outside, join(worktree, 'folder'));
    for (const path of ['.env', 'dangling', 'folder/a/b.txt', '../outside/victim']) {
      expect(resolveInCheckout(worktree, path).isErr()).toBe(true);
    }
  });

  test('a link to a file that is not there yet is followed to where it leads', () => {
    mkdirSync(join(worktree, 'config'));
    symlinkSync('config/new.env', join(worktree, '.env'));
    symlinkSync('.env', join(worktree, '.env.local'));
    symlinkSync('../../outside/new', join(worktree, 'config', 'out'));
    symlinkSync('config/out', join(worktree, 'chain'));
    symlinkSync('loop', join(worktree, 'loop'));
    for (const path of ['.env', '.env.local']) {
      const target = resolveInCheckout(worktree, path)._unsafeUnwrap();
      expect(target).toEndWith(join('worktree', 'config', 'new.env'));
    }
    expect(resolveInCheckout(worktree, 'chain')._unsafeUnwrapErr().message).toContain('outside');
    expect(resolveInCheckout(worktree, 'loop').isErr()).toBe(true);
  });

  test('a new file, and a link inside the checkout, resolve to where they land', () => {
    mkdirSync(join(worktree, 'config'));
    symlinkSync(join(worktree, 'config'), join(worktree, 'link'));
    expect(resolveInCheckout(worktree, 'a/b.txt')._unsafeUnwrap()).toEndWith('worktree/a/b.txt');
    expect(resolveInCheckout(worktree, 'link/x')._unsafeUnwrap()).toEndWith('worktree/config/x');
  });

  test.each([
    ['with ports', [{ name: 'web', basePort: 41000, envVars: ['PORT'] }], 'victim'],
    ['copied as it is', [], 'new'],
  ])('setup does not write the env file through a link: %s', async (_, portGroups, linked) => {
    writeFileSync(join(project, '.funny.json'), JSON.stringify({ envFiles: ['.env'], portGroups }));
    writeFileSync(join(project, '.env'), 'TOKEN=secret\nPORT=1\n');
    symlinkSync(join(outside, linked), join(worktree, '.env'));

    const result = await setupWorktree(project, worktree, undefined, {
      isPortAvailable: async () => true,
    });

    expect(readFileSync(join(outside, 'victim'), 'utf8')).toBe('original');
    expect(existsSync(join(outside, 'new'))).toBe(false);
    expect(result._unsafeUnwrap().postCreateErrors[0]).toContain('.env was not written');
  });

  test('the Claude assets of the project are not copied through a linked folder', async () => {
    mkdirSync(join(project, '.claude', 'skills'), { recursive: true });
    writeFileSync(join(project, '.claude', 'skills', 'a.md'), 'skill');
    symlinkSync(outside, join(worktree, '.claude'));
    await setupWorktree(project, worktree);
    expect(existsSync(join(outside, 'skills'))).toBe(false);
  });
});
