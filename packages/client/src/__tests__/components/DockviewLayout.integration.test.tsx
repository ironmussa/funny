import { afterEach, beforeEach, expect, test, vi, mock } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';

import { DockviewLayout } from '@/components/DockviewLayout';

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

test('real Dockview switches review tabs and restores the saved layout', async () => {
  const onActiveRightTabChange = vi.fn();
  function Workspace({ initialTab = 'changes' }: { initialTab?: string }) {
    const [activeTab, setActiveTab] = useState(initialTab);
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        rightTabs={[
          { id: 'changes', title: 'Changes', content: <div>Commit buttons</div> },
          { id: 'graph', title: 'History', content: <div>Commit history</div> },
        ]}
        activeRightTab={activeTab}
        onActiveRightTabChange={(id) => {
          setActiveTab(id);
          onActiveRightTabChange(id);
        }}
      />
    );
  }
  const { unmount } = render(<Workspace />);

  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  fireEvent.pointerDown(screen.getByText('History'), { button: 0 });
  fireEvent.pointerUp(screen.getByText('History'), { button: 0 });
  await waitFor(() => {
    expect(onActiveRightTabChange).toHaveBeenLastCalledWith('graph');
    expect(screen.getByText('Commit history')).toBeVisible();
    expect(screen.getByText('Commit buttons')).not.toBeVisible();
  }, WAIT);
  await waitFor(() => {
    const saved = JSON.parse(localStorage.getItem('dockview.layout.v9') ?? 'null');
    expect(Object.keys(saved?.panels ?? {}).sort()).toEqual([
      'center',
      'left',
      'right:changes',
      'right:graph',
    ]);
  }, WAIT);

  unmount();
  // The selected review tab is controlled by the parent (navigation state).
  render(<Workspace initialTab="graph" />);

  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  // Dockview restores the saved layout, then activates the controlled tab
  // asynchronously — wait for it instead of asserting on the first paint.
  await waitFor(() => {
    expect(screen.getByText('Commit history')).toBeVisible();
    expect(screen.getByText('Commit buttons')).not.toBeVisible();
  }, WAIT);
  fireEvent.pointerDown(screen.getByText('Changes'), { button: 0 });
  fireEvent.pointerUp(screen.getByText('Changes'), { button: 0 });
  await waitFor(() => {
    expect(onActiveRightTabChange).toHaveBeenLastCalledWith('changes');
    expect(screen.getByText('Commit buttons')).toBeVisible();
  }, WAIT);
}, 20_000);

test('closing and reopening the right pane keeps the selected review tab', async () => {
  // The open/close animation runs on requestAnimationFrame; finish it at once
  // so the test does not depend on frame timing under parallel load.
  stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now() + 10_000), 0),
  );
  const onActiveRightTabChange = vi.fn();
  function Workspace() {
    const [activeTab, setActiveTab] = useState('graph');
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen((o) => !o)}>
          toggle review
        </button>
        <DockviewLayout
          left={<div>Sidebar</div>}
          center={<div>Thread content</div>}
          rightTabs={[
            { id: 'changes', title: 'Changes', content: <div>Commit buttons</div> },
            { id: 'graph', title: 'History', content: <div>Commit history</div> },
            { id: 'ci', title: 'Actions', content: <div>Workflow runs</div> },
          ]}
          activeRightTab={activeTab}
          onActiveRightTabChange={(id) => {
            setActiveTab(id);
            onActiveRightTabChange(id);
          }}
          rightPaneOpen={open}
        />
      </>
    );
  }
  render(<Workspace />);

  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  await waitFor(() => expect(screen.getByText('Commit history')).toBeVisible(), WAIT);
  onActiveRightTabChange.mockClear();

  // Close: the pane's group is hidden, its panels stay where they are.
  fireEvent.click(screen.getByText('toggle review'));
  await waitFor(() => expect(screen.getByText('Commit history')).not.toBeVisible(), WAIT);
  // Reopen: the same group shows again.
  fireEvent.click(screen.getByText('toggle review'));
  await waitFor(() => {
    expect(screen.getByText('Commit history')).toBeVisible();
    expect(screen.getByText('Workflow runs')).not.toBeVisible();
  }, WAIT);
  expect(onActiveRightTabChange).not.toHaveBeenCalled();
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

test('a browser nested in the review group goes back there when it reopens', async () => {
  function Workspace({ browserOpen }: { browserOpen: boolean }) {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        rightTabs={[{ id: 'changes', title: 'Changes', content: <div>Commit buttons</div> }]}
        activeRightTab="changes"
        browser={<div>Browser page</div>}
        browserTitle="Browser"
        browserOpen={browserOpen}
      />
    );
  }
  const first = render(<Workspace browserOpen />);
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  await waitFor(() => {
    const saved = JSON.parse(localStorage.getItem('dockview.layout.v9') ?? 'null');
    expect(Object.keys(saved?.panels ?? {})).toContain('browser');
  }, WAIT);
  first.unmount();

  // The user dragged the browser in as a tab beside the review tabs.
  const saved = JSON.parse(localStorage.getItem('dockview.layout.v9') ?? 'null');
  nestBrowserIn(saved, 'right:changes');
  localStorage.setItem('dockview.layout.v9', JSON.stringify(saved));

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

const readSaved = () => JSON.parse(localStorage.getItem('dockview.layout.v9') ?? 'null');

test('a dock below the review dock stays below it when either closes and reopens', async () => {
  function Workspace({ review, desktop }: { review: boolean; desktop: boolean }) {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        rightTabs={[{ id: 'graph', title: 'History', content: <div>Commit history</div> }]}
        activeRightTab="graph"
        rightPaneOpen={review}
        sideDocks={[{ id: 'desktop', title: 'Desktop', content: <div>Screen</div>, open: desktop }]}
      />
    );
  }
  const first = render(<Workspace review desktop />);
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  await waitFor(() => expect(Object.keys(readSaved()?.panels ?? {})).toContain('desktop'), WAIT);
  first.unmount();

  // The user dragged the Desktop below the review dock: one column, two groups.
  const saved = readSaved();
  const root = saved.grid.root as SavedNode;
  const children = root.data as SavedNode[];
  const desktopLeaf = children.find((c) => leafViews(c).includes('desktop'))!;
  const reviewLeaf = children.find((c) => leafViews(c).includes('right:graph'))!;
  children.splice(children.indexOf(desktopLeaf), 1);
  children[children.indexOf(reviewLeaf)] = {
    type: 'branch',
    size: reviewLeaf.size,
    data: [
      { ...reviewLeaf, size: 300 },
      { ...desktopLeaf, size: 300 },
    ],
  };
  localStorage.setItem('dockview.layout.v9', JSON.stringify(saved));

  const { rerender } = render(<Workspace review desktop />);
  await waitFor(() => expect(screen.getByText('Screen')).toBeVisible(), WAIT);
  expect(branchHolding(readSaved().grid.root, 'right:graph', 'desktop')).toBeDefined();

  // Close and reopen the review dock, then the Desktop: nothing moves.
  localStorage.removeItem('dockview.layout.v9');
  rerender(<Workspace review={false} desktop />);
  rerender(<Workspace review desktop />);
  rerender(<Workspace review desktop={false} />);
  rerender(<Workspace review desktop />);
  await waitFor(() => {
    expect(screen.getByText('Commit history')).toBeVisible();
    expect(screen.getByText('Screen')).toBeVisible();
  }, WAIT);
  // The layout saved after the toggles (debounced) still has them in one column.
  await waitFor(() => expect(readSaved()).not.toBeNull(), WAIT);
  expect(branchHolding(readSaved().grid.root, 'right:graph', 'desktop')).toBeDefined();
}, 20_000);
