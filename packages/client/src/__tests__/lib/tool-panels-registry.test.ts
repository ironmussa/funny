import { describe, expect, test } from 'bun:test';

import {
  REVIEW_TAB_GROUPS,
  TOOL_DOCKS,
  TOOL_PANELS,
  type ToolPanelContext,
  findToolDock,
  findToolPanel,
  reviewPanelOf,
} from '@/lib/tool-panels/registry';

const ctx = (patch: Partial<ToolPanelContext> = {}): ToolPanelContext => ({
  hasThread: true,
  projectId: 'p1',
  scratch: false,
  canShowGit: true,
  canShowComments: true,
  board: false,
  ...patch,
});

const available = (c: ToolPanelContext) =>
  TOOL_PANELS.filter((p) => p.isAvailable(c)).map((p) => p.id);

describe('tool panel registry', () => {
  test('ids and Alt keys are unique', () => {
    const ids = TOOL_PANELS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const keys = TOOL_PANELS.flatMap((p) => (p.altKey ? [p.altKey] : []));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain('h'); // Alt+H is the share dialog
  });

  test('looks panels up by id', () => {
    expect(findToolPanel('comments')?.id).toBe('comments');
    // The files are their own dock, not one of the right panels.
    expect(findToolPanel('files')).toBeUndefined();
    // So are the factory's lanes.
    expect(findToolPanel('lanes')).toBeUndefined();
    expect(findToolPanel('tests')).toBeUndefined();
    expect(findToolPanel(null)).toBeUndefined();
  });

  test('a project thread with git has every panel', () => {
    expect(available(ctx())).toEqual(['review', 'github', 'comments', 'activity']);
  });

  test('a scratch thread has no review or files', () => {
    expect(
      available(ctx({ scratch: true, projectId: null, canShowGit: false, canShowComments: false })),
    ).toEqual(['activity']);
  });

  test('a read-only share without git view has no review', () => {
    expect(available(ctx({ canShowGit: false }))).toEqual(['comments', 'activity']);
  });

  test('compose mode on a project has review but no comments', () => {
    expect(available(ctx({ hasThread: false, canShowGit: false, canShowComments: false }))).toEqual(
      ['review', 'github', 'activity'],
    );
  });

  test('a board with nothing open keeps review, which says what to open', () => {
    const nothingOpen = ctx({
      hasThread: false,
      projectId: null,
      canShowGit: false,
      canShowComments: false,
    });
    expect(available(nothingOpen)).toEqual(['activity']);
    expect(available({ ...nothingOpen, board: true })).toEqual(['review', 'github', 'activity']);
  });

  test('a board does not enable review for an open thread without git', () => {
    expect(
      available(ctx({ board: true, scratch: true, projectId: null, canShowGit: false })),
    ).toEqual(['comments', 'activity']);
  });
});

describe('review tab groups', () => {
  test('every review sub-tab is in exactly one group', () => {
    const all = [...REVIEW_TAB_GROUPS.review, ...REVIEW_TAB_GROUPS.github];
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([
      'changes',
      'ci',
      'graph',
      'issues',
      'prs',
      'stash',
      'worktrees',
    ]);
  });

  test('the local checkout tabs are the review panel, the GitHub ones the GitHub panel', () => {
    expect(REVIEW_TAB_GROUPS.review).toEqual(['changes', 'graph', 'stash', 'worktrees']);
    expect(REVIEW_TAB_GROUPS.github).toEqual(['prs', 'ci', 'issues']);
    expect(reviewPanelOf('stash')).toBe('review');
    expect(reviewPanelOf('ci')).toBe('github');
  });
});

describe('tool dock catalog', () => {
  test('holds every panel (the lanes are view-wide) plus tests, terminal and browser, with unique ids', () => {
    const ids = TOOL_DOCKS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'review',
      'github',
      'comments',
      'activity',
      'lanes',
      'files',
      'tests',
      'terminal',
      'browser',
      'desktop',
    ]);
    // The desktop is its own dock beside the browser, not one of the right panels.
    expect(findToolDock('desktop')?.owner).toBe('desktop');
    // So are the files, so they can stay open beside the review panel.
    expect(findToolDock('files')?.owner).toBe('files');
    expect(findToolDock('files')?.altKey).toBe('f');
    // And the factory's lanes.
    expect(findToolDock('lanes')?.owner).toBe('lanes');
    expect(findToolDock('terminal')?.location).toBe('bottom');
    expect(findToolDock('tests')?.owner).toBe('tests');
  });

  test('the lanes are view-wide: offered with nothing open', () => {
    expect(findToolDock('lanes')?.viewWide).toBe(true);
    expect(findToolDock('lanes')?.isAvailable(ctx({ hasThread: false, projectId: null }))).toBe(
      true,
    );
  });

  test('project tools are not offered on a scratch thread', () => {
    const scratch = ctx({ scratch: true, projectId: null, canShowGit: false });
    expect(findToolDock('terminal')?.isAvailable(scratch)).toBe(false);
    expect(findToolDock('browser')?.isAvailable(scratch)).toBe(true);
  });
});
