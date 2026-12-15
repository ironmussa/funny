import { beforeAll, afterAll, beforeEach, describe, expect, test, vi, mock } from 'bun:test';
/**
 * Security HI-2 regression tests — `requirePickerPath` / `requireProjectPath`
 * must follow realpath so a symlink in $HOME (or a project tree) can't be
 * used to escape into `/etc`, another user's $HOME, etc.
 *
 * Pattern: create a real symlink in a tmp $HOME, mock `homedir()` to point
 * at that tmp dir, and assert that picker scope refuses to resolve the
 * symlink onto a blocked target.
 */
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { resolve } from 'path';

import { canCreateSymlinks, mocked } from '@funny/test-kit';

// Mock $HOME so the picker scope check operates against a sandboxed dir
// where we can plant symlinks at will. Compute the path inline inside the
// hoisted callback — top-level imports (resolve/tmpdir) aren't visible at
// hoist time. The callback imports `path` and the real `os` itself.
const { FAKE_HOME, OUTSIDE } = await (async () => {
  const pathMod = await import('path');
  const osMod = await import('os');
  const stamp = Date.now();
  return {
    FAKE_HOME: pathMod.resolve(osMod.tmpdir(), 'funny-path-scope-test-' + stamp),
    OUTSIDE: pathMod.resolve(osMod.tmpdir(), 'funny-path-scope-outside-' + stamp),
  };
})();

const actualOs = { ...(await import('os')) };
mock.module('os', () => ({ ...actualOs, homedir: vi.fn(() => FAKE_HOME) }));

// Stub the service registry so requireProjectPath() can pretend the test
// owns a project at `${FAKE_HOME}/proj`.
const { mockListProjects } = (() => ({ mockListProjects: vi.fn() }))();
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ projects: { listProjects: mockListProjects } }),
}));

import {
  listBrowseRoots,
  saveBrowseRoot,
  setBrowseRootsFileForTests,
} from '../../services/browse-roots-store.js';
import {
  isPathWithin,
  requirePickerPath,
  requireProjectPath,
  validateBrowseRoot,
  type BrowseRootRefusal,
} from '../../utils/path-scope.js';

// On Windows the picker scope is any drive path outside the Windows system
// dirs (path-scope.ts), so the POSIX $HOME / system-dir rules do not apply.
const posixPickerScope = process.platform !== 'win32';

beforeAll(() => {
  mkdirSync(FAKE_HOME, { recursive: true });
  mkdirSync(resolve(FAKE_HOME, 'proj'), { recursive: true });
  writeFileSync(resolve(FAKE_HOME, 'proj', 'README.md'), 'hello');
  mkdirSync(resolve(OUTSIDE, 'Downloads'), { recursive: true });
  mkdirSync(resolve(OUTSIDE, '.ssh'), { recursive: true });
  writeFileSync(resolve(OUTSIDE, 'file.txt'), 'x');

  // Windows refuses symlinks without Developer Mode; the symlink cases skip there.
  if (!canCreateSymlinks()) return;
  // Create symlinks pointing OUTSIDE $HOME — these are the attack vectors.
  symlinkSync('/etc', resolve(FAKE_HOME, 'sneaky-etc'));
  // Symlink inside the project that escapes to /etc.
  symlinkSync('/etc', resolve(FAKE_HOME, 'proj', 'sneaky-etc'));
});

afterAll(() => {
  rmSync(FAKE_HOME, { recursive: true, force: true });
  rmSync(OUTSIDE, { recursive: true, force: true });
});

beforeEach(() => {
  mocked(homedir).mockReturnValue(FAKE_HOME);
  mockListProjects.mockReset();
  mockListProjects.mockResolvedValue([{ path: resolve(FAKE_HOME, 'proj') }]);
  // Each test starts with no allowed roots.
  setBrowseRootsFileForTests(resolve(FAKE_HOME, `roots-${Math.random()}.json`));
  delete process.env.FUNNY_BROWSE_ROOTS;
});

describe('requirePickerPath — symlink escape (security HI-2)', () => {
  test('allows the root user home and clone destinations in containers', async () => {
    mocked(homedir).mockReturnValue('/root');
    expect(await requirePickerPath('/root')).toBeNull();
    expect(await requirePickerPath('/root/projects/new-repo')).toBeNull();
  });

  test.skipIf(!posixPickerScope)(
    'keeps root credentials and system paths blocked in containers',
    async () => {
      mocked(homedir).mockReturnValue('/root');
      for (const path of ['/root/.ssh', '/root/.aws/config', '/etc', '/var']) {
        expect((await requirePickerPath(path))?.status).toBe(403);
      }
    },
  );

  test.skipIf(!posixPickerScope)('denies root home for a different user', async () => {
    expect((await requirePickerPath('/root'))?.status).toBe(403);
  });

  test.skipIf(!canCreateSymlinks())('rejects a $HOME symlink whose realpath is /etc', async () => {
    const res = await requirePickerPath(resolve(FAKE_HOME, 'sneaky-etc'));
    expect(res).not.toBeNull();
    expect(res?.status).toBe(403);
  });

  test('allows a normal directory inside $HOME', async () => {
    const res = await requirePickerPath(resolve(FAKE_HOME, 'proj'));
    expect(res).toBeNull();
  });

  test.skipIf(!posixPickerScope)('rejects literal /etc', async () => {
    const res = await requirePickerPath('/etc');
    expect(res).not.toBeNull();
    expect(res?.status).toBe(403);
  });

  test('rejects path containing ..', async () => {
    const res = await requirePickerPath(`${FAKE_HOME}/proj/../../../etc`);
    expect(res).not.toBeNull();
    expect(res?.status).toBe(400);
  });
});

describe('requireProjectPath — symlink escape (security HI-2)', () => {
  test.skipIf(!canCreateSymlinks())(
    'rejects a symlink inside the project that escapes to /etc',
    async () => {
      const res = await requireProjectPath(resolve(FAKE_HOME, 'proj', 'sneaky-etc'), 'user-1');
      expect(res).not.toBeNull();
      expect(res?.status).toBe(403);
    },
  );

  test('allows a real path inside the project', async () => {
    const res = await requireProjectPath(resolve(FAKE_HOME, 'proj', 'README.md'), 'user-1');
    expect(res).toBeNull();
  });

  test('rejects a path under a different project the user does not own', async () => {
    const res = await requireProjectPath(resolve(FAKE_HOME, 'other-project'), 'user-1');
    expect(res).not.toBeNull();
    expect(res?.status).toBe(403);
  });
});

describe('isPathWithin', () => {
  test('matches the scope itself and its descendants', () => {
    expect(isPathWithin('/repo/.worktrees/t-1', '/repo/.worktrees/t-1')).toBe(true);
    expect(isPathWithin('/repo/.worktrees/t-1/src', '/repo/.worktrees/t-1')).toBe(true);
  });

  test('does not match a sibling that shares the prefix', () => {
    expect(isPathWithin('/repo/.worktrees/t-10', '/repo/.worktrees/t-1')).toBe(false);
    expect(isPathWithin('/repo', '/repo/.worktrees/t-1')).toBe(false);
  });

  test('normalizes both paths first', () => {
    expect(isPathWithin('/repo/.worktrees/t-1/src/../', '/repo/.worktrees/t-1/')).toBe(true);
    expect(isPathWithin('/repo/.worktrees/t-1/../t-2', '/repo/.worktrees/t-1')).toBe(false);
  });
});

describe.skipIf(!posixPickerScope)('requirePickerPath — allowed roots outside $HOME', () => {
  test('refuses a folder outside $HOME with outside-home and the home folder', async () => {
    const res = await requirePickerPath(resolve(OUTSIDE, 'Downloads'));
    expect(res?.status).toBe(403);
    const body = await res?.json();
    expect(body.code).toBe('outside-home');
    expect(body.home).toBe(FAKE_HOME);
  });

  test('a system directory is refused without outside-home', async () => {
    const body = await (await requirePickerPath('/etc'))?.json();
    expect(body.code).toBeUndefined();
  });

  test('a saved root opens it and its subfolders', async () => {
    saveBrowseRoot(OUTSIDE);
    expect(await requirePickerPath(OUTSIDE)).toBeNull();
    expect(await requirePickerPath(resolve(OUTSIDE, 'Downloads'))).toBeNull();
    expect(await requirePickerPath(resolve(OUTSIDE, 'Downloads', 'new-repo'))).toBeNull();
  });

  test('FUNNY_BROWSE_ROOTS opens a folder too', async () => {
    process.env.FUNNY_BROWSE_ROOTS = OUTSIDE;
    expect(await requirePickerPath(resolve(OUTSIDE, 'Downloads'))).toBeNull();
    expect(listBrowseRoots()).toEqual([{ path: OUTSIDE, source: 'env' }]);
  });

  test('credential folders stay blocked inside an allowed root', async () => {
    saveBrowseRoot(OUTSIDE);
    expect((await requirePickerPath(resolve(OUTSIDE, '.ssh')))?.status).toBe(403);
  });

  test('a saved root that fails validation is ignored', async () => {
    saveBrowseRoot('/');
    expect((await requirePickerPath('/opt'))?.status).toBe(403);
  });

  test.skipIf(!canCreateSymlinks())('a symlink in an allowed root cannot escape it', async () => {
    symlinkSync('/etc', resolve(OUTSIDE, 'sneaky'));
    saveBrowseRoot(OUTSIDE);
    expect((await requirePickerPath(resolve(OUTSIDE, 'sneaky')))?.status).toBe(403);
  });
});

describe.skipIf(!posixPickerScope)('validateBrowseRoot', () => {
  test('accepts an existing folder outside $HOME, as its realpath', () => {
    expect(validateBrowseRoot(OUTSIDE)).toEqual({ ok: true, path: OUTSIDE });
  });

  test.each<[string, BrowseRootRefusal]>([
    ['/', 'too-broad'],
    ['/tmp/..', 'traversal'],
    ['relative/dir', 'not-absolute'],
    ['/does/not/exist/funny', 'not-found'],
    ['/etc', 'blocked'],
    ['/var/lib', 'blocked'],
  ])('refuses %s (%s)', (path, reason) => {
    expect(validateBrowseRoot(path)).toEqual({ ok: false, reason });
  });

  test('refuses a folder in $HOME, a folder holding $HOME, files and credential folders', () => {
    expect(validateBrowseRoot(resolve(FAKE_HOME, 'proj'))).toEqual({
      ok: false,
      reason: 'inside-home',
    });
    // `resolve` drops the `..`: the parent of $HOME holds $HOME.
    expect(validateBrowseRoot(resolve(FAKE_HOME, '..'))).toEqual({
      ok: false,
      reason: 'too-broad',
    });
    expect(validateBrowseRoot(resolve(FAKE_HOME, '..', '..'))).toMatchObject({ ok: false });
    expect(validateBrowseRoot(resolve(OUTSIDE, 'file.txt'))).toEqual({
      ok: false,
      reason: 'not-directory',
    });
    expect(validateBrowseRoot(resolve(OUTSIDE, '.ssh'))).toEqual({ ok: false, reason: 'blocked' });
  });
});
