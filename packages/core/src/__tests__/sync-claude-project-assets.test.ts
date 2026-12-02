import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { canCreateSymlinks } from '@funny/test-kit';

import { syncClaudeProjectAssets } from '../ports/index.js';

// Windows refuses symlinks without Developer Mode, and every case plants one.
describe.skipIf(!canCreateSymlinks())('syncClaudeProjectAssets', () => {
  let root: string;
  let project: string;
  let worktree: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'sync-assets-'));
    project = join(root, 'project');
    worktree = join(root, 'worktree');
    // A skill kept in .agents/skills and linked from .claude/skills, as `npx skills` installs it.
    mkdirSync(join(project, '.agents/skills/gdp-ts'), { recursive: true });
    writeFileSync(join(project, '.agents/skills/gdp-ts/SKILL.md'), '# gdp-ts');
    mkdirSync(join(project, '.claude/skills/local'), { recursive: true });
    writeFileSync(join(project, '.claude/skills/local/SKILL.md'), '# local');
    symlinkSync('../../.agents/skills/gdp-ts', join(project, '.claude/skills/gdp-ts'));
    mkdirSync(worktree, { recursive: true });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('links the symlinked skill into the worktree', () => {
    syncClaudeProjectAssets(project, worktree);
    expect(readFileSync(join(worktree, '.claude/skills/gdp-ts/SKILL.md'), 'utf8')).toBe('# gdp-ts');
  });

  // A factory run prepares its worktree again on every step: the second sync
  // threw EINVAL ("cannot copy … to a subdirectory of self") on the link the
  // first one made, and stopped copying the rest.
  test('syncs again into a worktree it already synced', () => {
    syncClaudeProjectAssets(project, worktree);
    writeFileSync(join(project, '.claude/skills/local/SKILL.md'), '# local, edited');

    expect(() => syncClaudeProjectAssets(project, worktree)).not.toThrow();
    expect(readFileSync(join(worktree, '.claude/skills/local/SKILL.md'), 'utf8')).toBe(
      '# local, edited',
    );
    expect(realpathSync(join(worktree, '.claude/skills/gdp-ts'))).toBe(
      realpathSync(join(project, '.agents/skills/gdp-ts')),
    );
  });

  // When the links are tracked, the checkout already has them, relative. The
  // sync rewrote them as absolute links into the project, so the worktree
  // showed every one as modified and a factory retry refused to remove it
  // ("could not be removed without losing work").
  test('keeps a working link the checkout already has', () => {
    mkdirSync(join(worktree, '.agents/skills/gdp-ts'), { recursive: true });
    writeFileSync(join(worktree, '.agents/skills/gdp-ts/SKILL.md'), '# gdp-ts');
    mkdirSync(join(worktree, '.claude/skills'), { recursive: true });
    symlinkSync('../../.agents/skills/gdp-ts', join(worktree, '.claude/skills/gdp-ts'));

    syncClaudeProjectAssets(project, worktree);

    expect(readlinkSync(join(worktree, '.claude/skills/gdp-ts'))).toBe(
      '../../.agents/skills/gdp-ts',
    );
    expect(readFileSync(join(worktree, '.claude/skills/local/SKILL.md'), 'utf8')).toBe('# local');
  });

  // The worktree's branch has its own version of a tracked skill; the sync
  // copied the project checkout's (older) one over it, which dirtied the
  // worktree the same way.
  test("leaves the files the worktree's branch tracks", () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        cwd: worktree,
      });
    git('init', '-q');
    mkdirSync(join(worktree, '.claude/skills/local'), { recursive: true });
    writeFileSync(join(worktree, '.claude/skills/local/SKILL.md'), '# local, on the branch');
    git('add', '-A');
    git('commit', '-qm', 'init');

    syncClaudeProjectAssets(project, worktree);

    expect(readFileSync(join(worktree, '.claude/skills/local/SKILL.md'), 'utf8')).toBe(
      '# local, on the branch',
    );
    expect(git('status', '--porcelain', '--untracked-files=no').toString()).toBe('');
    // What the branch does not track is still copied.
    expect(readFileSync(join(worktree, '.claude/skills/gdp-ts/SKILL.md'), 'utf8')).toBe('# gdp-ts');
  });
});
