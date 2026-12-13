import { describe, expect, test } from 'bun:test';

import { launcherGroups } from '@/components/workbench/tool-launcher-groups';
import type { ToolPanelContext } from '@/lib/tool-panels/registry';
import { viewDef } from '@/lib/views/registry';

const ctx = (patch: Partial<ToolPanelContext> = {}): ToolPanelContext => ({
  hasThread: true,
  projectId: 'p1',
  scratch: false,
  canShowGit: true,
  canShowComments: true,
  board: false,
  ...patch,
});

const ids = (groups: ReturnType<typeof launcherGroups>) =>
  groups.flatMap((g) => g.tools.map((t) => t.id));

describe('launcherGroups', () => {
  test('the threads view lists every tool but the factory lanes, by group', () => {
    const groups = launcherGroups(ctx(), viewDef('threads'));
    expect(groups.map((g) => g.group)).toEqual(['git', 'github', 'workspace', 'thread']);
    expect(ids(groups)).toContain('stash');
    expect(ids(groups)).toContain('tests');
    expect(ids(groups)).not.toContain('lanes');
  });

  test('a board view hides what it does not accept, the factory adds its lanes', () => {
    const kanban = ids(launcherGroups(ctx({ board: true }), viewDef('kanban')));
    expect(kanban).not.toContain('stash');
    expect(kanban).not.toContain('worktrees');
    expect(kanban).not.toContain('tests');
    expect(ids(launcherGroups(ctx({ board: true }), viewDef('factory')))).toContain('lanes');
  });

  test('a scratch thread offers no git, github or project tool', () => {
    const groups = launcherGroups(
      ctx({ scratch: true, projectId: null, canShowGit: false }),
      viewDef('threads'),
    );
    expect(groups.map((g) => g.group)).not.toContain('git');
    expect(groups.map((g) => g.group)).not.toContain('github');
    expect(ids(groups)).not.toContain('files');
  });

  test('a single view lists nothing', () => {
    expect(launcherGroups(ctx(), viewDef('analytics'))).toEqual([]);
  });
});
