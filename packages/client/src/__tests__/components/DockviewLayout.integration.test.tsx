import { afterEach, beforeEach, expect, test, mock } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { STORAGE_KEY_LAYOUT } from '@/components/dockview/layout-ids';
import { DockviewLayout, type WorkbenchToolsSpec } from '@/components/DockviewLayout';
import {
  closeTool,
  openTool,
  resetWorkbenchControllerForTests,
} from '@/components/workbench/workbench-controller';
import { type ToolId, findTool } from '@/lib/tool-panels/registry';
import { useWorkbenchStore } from '@/stores/workbench-store';

mock.module('next-themes', () => ({
  useTheme: () => ({ resolvedTheme: 'light' }),
}));

beforeEach(() => {
  localStorage.clear();
  stubGlobal('PointerEvent', MouseEvent);
});
afterEach(() => {
  cleanup();
  unstubAllGlobals();
});

// Real Dockview + a debounced layout save: generous waits so the test stays
// deterministic under full-suite parallel load (it takes ~1s in isolation).
const WAIT = { timeout: 5_000 };

/** A workbench whose tools show a label, plus a Changes search box that keeps its own state. */
function workbenchOf(labels: Partial<Record<ToolId, string>>): WorkbenchToolsSpec {
  return {
    // SAFETY: the keys of `labels` are ToolIds.
    tools: Object.keys(labels) as ToolId[],
    title: (toolId) => findTool(toolId)?.titleFallback ?? toolId,
    newTabTitle: 'New tab',
    renderLauncher: (panelId) => <div>Launcher {panelId}</div>,
    render: (toolId) =>
      toolId === 'changes' ? (
        <div>
          {labels.changes}
          <input aria-label="changes search" />
        </div>
      ) : (
        <div>{labels[toolId]}</div>
      ),
  };
}

const GIT_WORKBENCH = workbenchOf({
  changes: 'Commit buttons',
  history: 'Commit history',
  prs: 'Pull request list',
});

function clickTab(label: string) {
  fireEvent.pointerDown(screen.getByText(label), { button: 0 });
  fireEvent.pointerUp(screen.getByText(label), { button: 0 });
}

beforeEach(() => resetWorkbenchControllerForTests());

test('real Dockview opens workbench tools as tabs and restores the saved layout', async () => {
  function Workspace() {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        workbench={GIT_WORKBENCH}
      />
    );
  }
  const { unmount } = render(<Workspace />);
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('changes');
  openTool('history');
  await waitFor(() => {
    expect(screen.getByText('Commit history')).toBeVisible();
    expect(screen.getByText('Commit buttons')).not.toBeVisible();
  }, WAIT);
  clickTab('Changes');
  await waitFor(() => expect(screen.getByText('Commit buttons')).toBeVisible(), WAIT);
  await waitFor(() => {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY_LAYOUT) ?? 'null');
    expect(Object.keys(saved?.panels ?? {}).sort()).toEqual([
      'center',
      'left',
      'tool:changes',
      'tool:history',
    ]);
  }, WAIT);

  unmount();
  resetWorkbenchControllerForTests();
  render(<Workspace />);
  // The saved layout brings the tool tabs back, and the controller sees them.
  await waitFor(() => {
    expect(screen.getByText('Commit buttons')).toBeVisible();
    expect(useWorkbenchStore.getState().openPanelIds).toEqual(['tool:changes', 'tool:history']);
  }, WAIT);
}, 20_000);

test('switching from Changes to Pull Requests keeps Changes as it was', async () => {
  // Regression: the Local and GitHub groups replaced each other's tabs, so
  // opening PRs reset Changes' search and scroll.
  render(
    <DockviewLayout
      left={<div>Sidebar</div>}
      center={<div>Thread content</div>}
      workbench={GIT_WORKBENCH}
    />,
  );
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('changes');
  const search = await screen.findByLabelText('changes search', {}, WAIT);
  fireEvent.change(search, { target: { value: 'src/app' } });

  openTool('prs');
  await waitFor(() => expect(screen.getByText('Pull request list')).toBeVisible(), WAIT);
  expect(useWorkbenchStore.getState().openPanelIds).toEqual(['tool:changes', 'tool:prs']);

  openTool('changes');
  await waitFor(() => expect(screen.getByText('Commit buttons')).toBeVisible(), WAIT);
  expect(screen.getByLabelText<HTMLInputElement>('changes search').value).toBe('src/app');
}, 20_000);

test('closing one tool tab leaves the others open', async () => {
  render(
    <DockviewLayout
      left={<div>Sidebar</div>}
      center={<div>Thread content</div>}
      workbench={GIT_WORKBENCH}
    />,
  );
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('changes');
  openTool('history');
  openTool('prs');
  await waitFor(() => expect(screen.getByText('Pull request list')).toBeVisible(), WAIT);
  closeTool('history');
  await waitFor(() => {
    expect(screen.queryByText('Commit history')).toBeNull();
    expect(useWorkbenchStore.getState().openPanelIds).toEqual(['tool:changes', 'tool:prs']);
  }, WAIT);
  expect(tabsBeside('Changes')).toEqual(['Changes', 'Pull Requests']);
}, 20_000);

type GridNode = { type: 'branch' | 'leaf'; data: GridNode[] | { views: string[] } };

/** Move the browser panel of a saved layout into the group of `targetPanel`. */
function nestBrowserIn(layout: { grid: { root: GridNode } }, targetPanel: string) {
  const visit = (node: GridNode): boolean => {
    if (node.type === 'leaf') return false;
    const children = node.data as GridNode[];
    const own = children.findIndex(
      (c) => c.type === 'leaf' && (c.data as { views: string[] }).views.includes('browser'),
    );
    if (own !== -1) children.splice(own, 1);
    for (const c of children) {
      if (c.type === 'leaf' && (c.data as { views: string[] }).views.includes(targetPanel)) {
        (c.data as { views: string[] }).views.push('browser');
      } else visit(c);
    }
    return own !== -1;
  };
  visit(layout.grid.root);
}

/** The labels of the tabs that share a group with the tab labelled `label`. */
function tabsBeside(label: string): string[] {
  const container = screen.getByText(label).closest('.dv-tabs-container');
  return Array.from(container?.querySelectorAll('.dv-tab') ?? []).map(
    (tab) => tab.textContent ?? '',
  );
}

test('a browser nested beside a tool tab goes back there when it reopens', async () => {
  const workbench = workbenchOf({ changes: 'Commit buttons' });
  function Workspace({ browserOpen }: { browserOpen: boolean }) {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        workbench={workbench}
        browser={<div>Browser page</div>}
        browserTitle="Browser"
        browserOpen={browserOpen}
      />
    );
  }
  const first = render(<Workspace browserOpen />);
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('changes');
  await waitFor(() => {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY_LAYOUT) ?? 'null');
    expect(Object.keys(saved?.panels ?? {})).toContain('browser');
    expect(Object.keys(saved?.panels ?? {})).toContain('tool:changes');
  }, WAIT);
  first.unmount();
  resetWorkbenchControllerForTests();

  // The user dragged the browser in as a tab beside the Changes tab.
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY_LAYOUT) ?? 'null');
  nestBrowserIn(saved, 'tool:changes');
  localStorage.setItem(STORAGE_KEY_LAYOUT, JSON.stringify(saved));

  const { rerender } = render(<Workspace browserOpen />);
  await waitFor(() => expect(tabsBeside('Changes')).toEqual(['Changes', 'Browser']), WAIT);

  // A thread switch (or the first message of a new thread) closes it, another reopens it.
  rerender(<Workspace browserOpen={false} />);
  await waitFor(() => expect(screen.queryByText('Browser')).toBeNull(), WAIT);
  rerender(<Workspace browserOpen />);
  await waitFor(() => expect(tabsBeside('Changes')).toEqual(['Changes', 'Browser']), WAIT);
}, 20_000);

test('the terminal group keeps its place when the selection has no terminals', async () => {
  const terminal = (id: string) => ({
    id,
    title: `Terminal ${id}`,
    content: <div>shell {id}</div>,
  });
  function Workspace({
    tabs,
    open,
  }: {
    tabs: { id: string; title: string; content: ReactNode }[];
    open: boolean;
  }) {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        bottomTabs={tabs}
        activeBottomTab={tabs[0]?.id}
        bottomPaneOpen={open}
      />
    );
  }
  const { rerender } = render(<Workspace tabs={[terminal('a')]} open />);
  expect(await screen.findByText('Terminal a', {}, WAIT)).toBeVisible();
  const group = screen.getByText('Terminal a').closest('.dv-groupview');
  expect(group).not.toBeNull();

  // A grid column of a project with no terminals: the group is hidden, not removed.
  rerender(<Workspace tabs={[]} open={false} />);
  // Then a column of a project with a terminal: its tab joins the same group.
  rerender(<Workspace tabs={[terminal('b')]} open />);
  await waitFor(() => expect(screen.getByText('Terminal b')).toBeVisible(), WAIT);
  expect(screen.getByText('Terminal b').closest('.dv-groupview')).toBe(group);
  expect(screen.queryByText('Terminal a')).toBeNull();
}, 20_000);

type SavedNode = {
  type: 'branch' | 'leaf';
  data: SavedNode[] | { views: string[] };
  size?: number;
  visible?: boolean;
};

const leafViews = (node: SavedNode) =>
  node.type === 'leaf' ? (node.data as { views: string[] }).views : [];

/** The column holding only the leaves of `a` and `b` (one above the other), if any. */
function branchHolding(node: SavedNode, a: string, b: string): SavedNode | undefined {
  if (node.type === 'leaf') return undefined;
  const children = node.data as SavedNode[];
  const holds = (id: string) => children.some((c) => leafViews(c).includes(id));
  if (children.length === 2 && holds(a) && holds(b)) return node;
  for (const c of children) {
    const found = branchHolding(c, a, b);
    if (found) return found;
  }
  return undefined;
}

const readSaved = () => JSON.parse(localStorage.getItem(STORAGE_KEY_LAYOUT) ?? 'null');

test('a dock below a tool tab stays below it when it closes and reopens', async () => {
  const workbench = workbenchOf({ history: 'Commit history' });
  function Workspace({ desktop }: { desktop: boolean }) {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        workbench={workbench}
        sideDocks={[{ id: 'desktop', title: 'Desktop', content: <div>Screen</div>, open: desktop }]}
      />
    );
  }
  const first = render(<Workspace desktop />);
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('history');
  await waitFor(() => {
    const panels = Object.keys(readSaved()?.panels ?? {});
    expect(panels).toContain('desktop');
    expect(panels).toContain('tool:history');
  }, WAIT);
  first.unmount();
  resetWorkbenchControllerForTests();

  // The user dragged the Desktop below the History tab: one column, two groups.
  const saved = readSaved();
  const root = saved.grid.root as SavedNode;
  const children = root.data as SavedNode[];
  const desktopLeaf = children.find((c) => leafViews(c).includes('desktop'))!;
  const toolLeaf = children.find((c) => leafViews(c).includes('tool:history'))!;
  children.splice(children.indexOf(desktopLeaf), 1);
  children[children.indexOf(toolLeaf)] = {
    type: 'branch',
    size: toolLeaf.size,
    data: [
      { ...toolLeaf, size: 300 },
      { ...desktopLeaf, size: 300 },
    ],
  };
  localStorage.setItem(STORAGE_KEY_LAYOUT, JSON.stringify(saved));

  const { rerender } = render(<Workspace desktop />);
  await waitFor(() => expect(screen.getByText('Screen')).toBeVisible(), WAIT);
  expect(branchHolding(readSaved().grid.root, 'tool:history', 'desktop')).toBeDefined();

  localStorage.removeItem(STORAGE_KEY_LAYOUT);
  rerender(<Workspace desktop={false} />);
  rerender(<Workspace desktop />);
  await waitFor(() => {
    expect(screen.getByText('Commit history')).toBeVisible();
    expect(screen.getByText('Screen')).toBeVisible();
  }, WAIT);
  await waitFor(() => expect(readSaved()).not.toBeNull(), WAIT);
  expect(branchHolding(readSaved().grid.root, 'tool:history', 'desktop')).toBeDefined();
}, 20_000);
