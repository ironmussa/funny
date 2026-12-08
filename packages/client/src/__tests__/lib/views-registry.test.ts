import { describe, expect, test } from 'bun:test';

import {
  type ViewInputs,
  VIEWS,
  boardViewOf,
  resolveActiveView,
  reviewTabFor,
  reviewTabNeedsThread,
  showsNavigator,
  viewAcceptsDock,
  viewDef,
  viewHasNavigator,
} from '@/lib/views/registry';

const inputs = (patch: Partial<ViewInputs> = {}): ViewInputs => ({
  settingsOpen: false,
  generalSettingsOpen: false,
  analyticsOpen: false,
  artifactsOpen: false,
  testRunnerOpen: false,
  automationInboxOpen: false,
  addProjectOpen: false,
  liveColumnsOpen: false,
  allThreadsOpen: false,
  workflowsProjectId: null,
  externalClaudeSessionId: null,
  leftView: { view: 'threads', fillsWindow: false },
  ...patch,
});

const resolved = (patch: Partial<ViewInputs> = {}) => {
  const v = resolveActiveView(inputs(patch));
  return { id: v.def.id, fills: v.boardFillsWindow, tests: v.testsInCenter };
};

describe('view registry', () => {
  test('ids are unique and every composed view declares docks and review tabs', () => {
    const ids = VIEWS.map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const v of VIEWS) {
      if (v.kind === 'composed') {
        expect(v.docks.length).toBeGreaterThan(0);
        if (v.docks.includes('review')) expect(v.reviewTabs.length).toBeGreaterThan(0);
      }
    }
  });

  test('the board views share their docks and review tabs; the factory adds its lanes', () => {
    const boards = (['inbox', 'kanban', 'factory'] as const).map((id) => {
      const def = viewDef(id);
      if (def.kind !== 'composed') throw new Error(`${id} is not composed`);
      return def;
    });
    const [inbox, kanban, factory] = boards;
    for (const b of boards) {
      expect(b.board).toBe(true);
      expect(b.reviewTabs).toEqual(inbox!.reviewTabs);
    }
    expect(kanban!.docks).toEqual(inbox!.docks);
    expect(factory!.docks).toEqual([...inbox!.docks, 'lanes']);
  });

  test('single views accept no dock; board views refuse tests', () => {
    expect(viewAcceptsDock(viewDef('analytics'), 'review')).toBe(false);
    expect(viewAcceptsDock(viewDef('factory'), 'tests')).toBe(false);
    expect(viewAcceptsDock(viewDef('factory'), 'review')).toBe(true);
    expect(viewAcceptsDock(viewDef('threads'), 'tests')).toBe(true);
  });

  test('only the factory accepts the lanes dock, and opens it by default', () => {
    const factory = viewDef('factory');
    expect(viewAcceptsDock(factory, 'lanes')).toBe(true);
    expect(factory.kind === 'composed' && factory.defaultDocks).toEqual(['lanes']);
    for (const id of ['threads', 'grid', 'inbox', 'kanban', 'analytics'] as const) {
      const view = viewDef(id);
      expect(viewAcceptsDock(view, 'lanes')).toBe(false);
      if (view.kind === 'composed') expect(view.defaultDocks).toEqual([]);
    }
  });

  test('the composed views and the settings have a navigator; workflows and analytics none', () => {
    expect(viewHasNavigator(viewDef('threads'))).toBe(true);
    expect(viewHasNavigator(viewDef('factory'))).toBe(true);
    expect(viewHasNavigator(viewDef('project-settings'))).toBe(true);
    expect(viewHasNavigator(viewDef('workflows'))).toBe(false);
    expect(viewHasNavigator(viewDef('analytics'))).toBe(false);
  });

  test('the tests fill the window like a board: no navigator beside them', () => {
    expect(showsNavigator(resolveActiveView(inputs()))).toBe(true);
    expect(showsNavigator(resolveActiveView(inputs({ testRunnerOpen: true })))).toBe(false);
    expect(
      showsNavigator(resolveActiveView(inputs({ testRunnerOpen: true, liveColumnsOpen: true }))),
    ).toBe(false);
    // A board view does not accept the tests: the flag is ignored there.
    expect(
      showsNavigator(
        resolveActiveView(
          inputs({ testRunnerOpen: true, leftView: { view: 'kanban', fillsWindow: false } }),
        ),
      ),
    ).toBe(true);
  });

  test('board views show no stash or worktrees tab and fall back to their first tab', () => {
    expect(reviewTabFor(viewDef('factory'), 'stash')).toBe('changes');
    expect(reviewTabFor(viewDef('factory'), 'ci')).toBe('ci');
    expect(reviewTabFor(viewDef('threads'), 'worktrees')).toBe('worktrees');
  });

  test("a board's Changes and History need an open thread; the repo tabs and the thread views do not", () => {
    for (const board of ['factory', 'kanban', 'inbox'] as const) {
      expect(reviewTabNeedsThread(viewDef(board), 'changes')).toBe(true);
      expect(reviewTabNeedsThread(viewDef(board), 'graph')).toBe(true);
      expect(reviewTabNeedsThread(viewDef(board), 'prs')).toBe(false);
    }
    expect(reviewTabNeedsThread(viewDef('threads'), 'changes')).toBe(false);
    expect(reviewTabNeedsThread(viewDef('grid'), 'graph')).toBe(false);
  });
});

describe('resolveActiveView precedence', () => {
  const cases: Array<[string, Partial<ViewInputs>, ReturnType<typeof resolved>]> = [
    ['nothing open', {}, { id: 'threads', fills: false, tests: false }],
    [
      'workflows wins over everything',
      { workflowsProjectId: 'p', generalSettingsOpen: true, analyticsOpen: true },
      { id: 'workflows', fills: false, tests: false },
    ],
    [
      'preferences over project settings',
      { generalSettingsOpen: true, settingsOpen: true },
      { id: 'preferences', fills: false, tests: false },
    ],
    [
      'project settings over analytics',
      { settingsOpen: true, analyticsOpen: true },
      { id: 'project-settings', fills: false, tests: false },
    ],
    [
      'analytics over an external session',
      { analyticsOpen: true, externalClaudeSessionId: 's' },
      { id: 'analytics', fills: false, tests: false },
    ],
    [
      'an external session ignores the tests',
      { externalClaudeSessionId: 's', testRunnerOpen: true },
      { id: 'external-session', fills: false, tests: false },
    ],
    [
      'tests in the threads view',
      { testRunnerOpen: true },
      { id: 'threads', fills: false, tests: true },
    ],
    [
      'the inbox does not accept the tests',
      { testRunnerOpen: true, automationInboxOpen: true },
      { id: 'inbox', fills: true, tests: false },
    ],
    [
      'tests in the grid',
      { testRunnerOpen: true, liveColumnsOpen: true },
      { id: 'grid', fills: false, tests: true },
    ],
    [
      'a board filling the window does not accept the tests',
      { testRunnerOpen: true, leftView: { view: 'kanban', fillsWindow: true } },
      { id: 'kanban', fills: true, tests: false },
    ],
    [
      'the factory beside a thread does not accept the tests',
      { testRunnerOpen: true, leftView: { view: 'factory', fillsWindow: false } },
      { id: 'factory', fills: false, tests: false },
    ],
    [
      'the inbox over add-project',
      { automationInboxOpen: true, addProjectOpen: true },
      { id: 'inbox', fills: true, tests: false },
    ],
    [
      'add-project over all-threads',
      { addProjectOpen: true, allThreadsOpen: true },
      { id: 'add-project', fills: false, tests: false },
    ],
    [
      'all-threads over the grid',
      { allThreadsOpen: true, liveColumnsOpen: true },
      { id: 'all-threads', fills: false, tests: false },
    ],
    [
      'the grid over a board filling the window',
      { liveColumnsOpen: true, leftView: { view: 'factory', fillsWindow: true } },
      { id: 'grid', fills: false, tests: false },
    ],
    [
      'kanban filling the window',
      { leftView: { view: 'kanban', fillsWindow: true } },
      { id: 'kanban', fills: true, tests: false },
    ],
    [
      'factory beside a thread',
      { leftView: { view: 'factory', fillsWindow: false } },
      { id: 'factory', fills: false, tests: false },
    ],
    [
      '/inbox before the route sync sets the flag',
      { leftView: { view: 'inbox', fillsWindow: true } },
      { id: 'inbox', fills: true, tests: false },
    ],
    [
      'inbox beside a thread',
      { leftView: { view: 'inbox', fillsWindow: false } },
      { id: 'inbox', fills: false, tests: false },
    ],
  ];

  for (const [name, patch, expected] of cases) {
    test(name, () => expect(resolved(patch)).toEqual(expected));
  }

  test('boardViewOf names only board views', () => {
    expect(boardViewOf(resolveActiveView(inputs({ automationInboxOpen: true })))).toBe('inbox');
    expect(boardViewOf(resolveActiveView(inputs({ liveColumnsOpen: true })))).toBeNull();
  });
});
