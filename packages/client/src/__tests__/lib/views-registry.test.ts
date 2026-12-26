import { describe, expect, test } from 'bun:test';

import { TOOLS } from '@/lib/tool-panels/registry';
import {
  type ViewInputs,
  VIEWS,
  boardViewOf,
  resolveActiveView,
  toolNeedsThread,
  showsNavigator,
  showsWorkbench,
  viewAcceptsTool,
  viewDef,
  viewHasNavigator,
} from '@/lib/views/registry';

const inputs = (patch: Partial<ViewInputs> = {}): ViewInputs => ({
  analyticsOpen: false,
  artifactsOpen: false,
  codeToursOpen: false,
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

describe('showsWorkbench', () => {
  const shows = (patch: Partial<ViewInputs>) => showsWorkbench(resolveActiveView(inputs(patch)));

  test('only with threads on screen: no board without a thread has one', () => {
    expect(shows({})).toBe(true);
    expect(shows({ liveColumnsOpen: true })).toBe(true);
    expect(shows({ analyticsOpen: true })).toBe(false);
    expect(shows({ automationInboxOpen: true })).toBe(false);
    expect(shows({ leftView: { view: 'kanban', fillsWindow: true } })).toBe(false);
    expect(shows({ leftView: { view: 'factory', fillsWindow: true } })).toBe(false);
    // A thread opened from a board has its tools, but not one read in the inbox.
    expect(shows({ leftView: { view: 'inbox', fillsWindow: false } })).toBe(false);
    expect(shows({ leftView: { view: 'kanban', fillsWindow: false } })).toBe(true);
    expect(shows({ leftView: { view: 'factory', fillsWindow: false } })).toBe(true);
  });
});

describe('view registry', () => {
  test('ids are unique and every composed view declares its tools', () => {
    const ids = VIEWS.map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const v of VIEWS) {
      if (v.kind === 'composed') expect(v.tools.length).toBeGreaterThan(0);
    }
  });

  test('the threads view accepts every catalog tool but the lanes, so the launcher lists it', () => {
    const missing = TOOLS.map((t) => t.id).filter(
      (id) => id !== 'lanes' && !viewAcceptsTool(viewDef('threads'), id),
    );
    expect(missing).toEqual([]);
  });

  test('the board views share their tools; the factory adds its lanes', () => {
    const boards = (['inbox', 'kanban', 'factory'] as const).map((id) => {
      const def = viewDef(id);
      if (def.kind !== 'composed') throw new Error(`${id} is not composed`);
      return def;
    });
    const [inbox, kanban, factory] = boards;
    for (const b of boards) {
      expect(b.board).toBe(true);
      expect(b.threadTools).toEqual(['changes', 'history']);
    }
    expect(kanban!.tools).toEqual(inbox!.tools);
    expect(factory!.tools).toEqual([...inbox!.tools, 'lanes']);
  });

  test('single views accept no tool; board views refuse the local-checkout tools and tests', () => {
    expect(viewAcceptsTool(viewDef('analytics'), 'changes')).toBe(false);
    for (const tool of ['tests', 'stash', 'worktrees'] as const) {
      expect(viewAcceptsTool(viewDef('factory'), tool)).toBe(false);
      expect(viewAcceptsTool(viewDef('threads'), tool)).toBe(true);
    }
    expect(viewAcceptsTool(viewDef('factory'), 'changes')).toBe(true);
  });

  test('only the factory accepts the lanes, and no view opens a tool by default', () => {
    expect(viewAcceptsTool(viewDef('factory'), 'lanes')).toBe(true);
    for (const id of ['threads', 'grid', 'inbox', 'kanban', 'analytics'] as const) {
      expect(viewAcceptsTool(viewDef(id), 'lanes')).toBe(false);
    }
    for (const view of VIEWS) {
      if (view.kind === 'composed') expect(view.defaultTools).toEqual([]);
    }
  });

  test('the composed views have a navigator; workflows and analytics none', () => {
    expect(viewHasNavigator(viewDef('threads'))).toBe(true);
    expect(viewHasNavigator(viewDef('factory'))).toBe(true);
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

  test("a board's Changes and History need an open thread; the repo tools and the thread views do not", () => {
    for (const board of ['factory', 'kanban', 'inbox'] as const) {
      expect(toolNeedsThread(viewDef(board), 'changes')).toBe(true);
      expect(toolNeedsThread(viewDef(board), 'history')).toBe(true);
      expect(toolNeedsThread(viewDef(board), 'prs')).toBe(false);
    }
    expect(toolNeedsThread(viewDef('threads'), 'changes')).toBe(false);
    expect(toolNeedsThread(viewDef('grid'), 'history')).toBe(false);
  });
});

describe('resolveActiveView precedence', () => {
  const cases: Array<[string, Partial<ViewInputs>, ReturnType<typeof resolved>]> = [
    ['nothing open', {}, { id: 'threads', fills: false, tests: false }],
    [
      'workflows wins over everything',
      { workflowsProjectId: 'p', analyticsOpen: true },
      { id: 'workflows', fills: false, tests: false },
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
