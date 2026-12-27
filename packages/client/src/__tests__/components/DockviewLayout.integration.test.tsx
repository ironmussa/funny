import { afterEach, beforeEach, expect, test, mock, spyOn } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, StrictMode } from 'react';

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

test('tools still open after StrictMode replays the effects of the layout', async () => {
  // Regression: Dockview 8.11 keeps its instance and calls `onReady` only once,
  // so the workbench stayed detached and opening any tool did nothing.
  render(
    <StrictMode>
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        workbench={workbenchOf({ desktop: 'Desktop screen' })}
      />
    </StrictMode>,
  );
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('desktop');
  await waitFor(() => expect(screen.getByText('Desktop screen')).toBeVisible(), WAIT);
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

/** The labels of the tabs that share a group with the tab labelled `label`. */
function tabsBeside(label: string): string[] {
  const container = screen.getByText(label).closest('.dv-tabs-container');
  return Array.from(container?.querySelectorAll('.dv-tab') ?? []).map(
    (tab) => tab.textContent ?? '',
  );
}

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

test('a terminal opened from the launcher joins the workbench and ignores Ctrl+`', async () => {
  const workbench = workbenchOf({ changes: 'Commit buttons' });
  const terminal = {
    id: 'w1',
    title: 'Terminal w1',
    content: <div>workbench shell</div>,
    placement: 'right' as const,
  };
  function Workspace({ bottomOpen, tabs }: { bottomOpen: boolean; tabs: (typeof terminal)[] }) {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div>Thread content</div>}
        workbench={workbench}
        bottomTabs={tabs}
        activeBottomTab={tabs[0]?.id}
        bottomPaneOpen={bottomOpen}
      />
    );
  }
  const { rerender } = render(<Workspace bottomOpen={false} tabs={[]} />);
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('changes');
  await waitFor(() => expect(screen.getByText('Commit buttons')).toBeVisible(), WAIT);

  // Launching a workbench terminal joins Changes even while the bottom area stays closed.
  rerender(<Workspace bottomOpen={false} tabs={[terminal]} />);
  await waitFor(() => expect(tabsBeside('Changes')).toEqual(['Changes', 'Terminal w1']), WAIT);
  expect(screen.getByText('workbench shell')).toBeInTheDocument();

  // Toggling the bottom area (Ctrl+`) leaves the workbench's terminal where it is.
  rerender(<Workspace bottomOpen tabs={[terminal]} />);
  rerender(<Workspace bottomOpen={false} tabs={[terminal]} />);
  await waitFor(() => expect(tabsBeside('Changes')).toEqual(['Changes', 'Terminal w1']), WAIT);
  expect(screen.getByText('workbench shell')).toBeInTheDocument();
}, 20_000);

test("the workbench's group, and no other, carries the mark of its left border", async () => {
  // Regression: globals.css looked for the mark in the group, and nothing set
  // it there, so the right side had no border.
  render(
    <DockviewLayout
      left={<div>Sidebar</div>}
      center={<div>Thread content</div>}
      workbench={GIT_WORKBENCH}
    />,
  );
  expect(await screen.findByText('Thread content', {}, WAIT)).toBeVisible();
  openTool('changes');
  await waitFor(() => expect(screen.getByText('Commit buttons')).toBeVisible(), WAIT);

  const marked = [...document.querySelectorAll('.dv-groupview')].filter((group) =>
    group.querySelector('.dv-funny-right-tab'),
  );
  expect(marked).toHaveLength(1);
  expect(marked[0]).toHaveTextContent('Changes');
}, 20_000);

test('a terminal tab is the same tab as a workbench tool, with the same close button', async () => {
  // Regression: terminals had Dockview's own tab, whose X was larger and had no icon beside the title.
  const closed: string[] = [];
  render(
    <DockviewLayout
      left={<div>Sidebar</div>}
      center={<div>Thread content</div>}
      workbench={GIT_WORKBENCH}
      bottomTabs={[{ id: 'a', title: 'Terminal a', content: <div>shell</div> }]}
      activeBottomTab="a"
      bottomPaneOpen
      onBottomTabClose={(id) => closed.push(id)}
    />,
  );
  expect(await screen.findByText('Terminal a', {}, WAIT)).toBeVisible();
  openTool('changes');
  const toolClose = await screen.findByTestId('workbench-tab-close-tool:changes', {}, WAIT);
  const terminalClose = screen.getByTestId('workbench-tab-close-bottom:a');
  expect(terminalClose.className).toBe(toolClose.className);
  expect(terminalClose.innerHTML).toBe(toolClose.innerHTML);
  // The terminal's group is not marked as the workbench's.
  expect(terminalClose.closest('.dv-funny-right-tab')).toBeNull();

  fireEvent.click(terminalClose);
  await waitFor(() => expect(closed).toEqual(['a']), WAIT);
}, 20_000);

test('the first terminal keeps the scroll position of what the center shows', async () => {
  // Regression: splitting the center takes it out of the page and puts it back,
  // which resets its scrollers. Every conversation of the grid went blank.
  const terminal = { id: 't1', title: 'Terminal 1', content: <div>Shell</div> };
  function Workspace({ open }: { open: boolean }) {
    return (
      <DockviewLayout
        left={<div>Sidebar</div>}
        center={<div data-testid="conversation">Thread content</div>}
        bottomTabs={open ? [terminal] : []}
        bottomPaneOpen={open}
      />
    );
  }
  const { rerender } = render(<Workspace open={false} />);
  const conversation = await screen.findByTestId('conversation', {}, WAIT);
  conversation.scrollTop = 1200;
  conversation.scrollLeft = 40;
  fireEvent.scroll(conversation);

  // The test DOM keeps the offset of a detached element; a browser does not.
  let detached = 0;
  const { remove } = Element.prototype;
  const spy = spyOn(Element.prototype, 'remove').mockImplementation(function (this: Element) {
    const holdsIt = this.contains(conversation);
    remove.call(this);
    if (!holdsIt) return;
    detached++;
    conversation.scrollTop = 0;
    conversation.scrollLeft = 0;
  });
  try {
    rerender(<Workspace open />);
    expect(await screen.findByText('Shell', {}, WAIT)).toBeInTheDocument();
  } finally {
    spy.mockRestore();
  }

  expect(detached).toBeGreaterThan(0);
  expect(conversation.scrollTop).toBe(1200);
  expect(conversation.scrollLeft).toBe(40);
}, 20_000);
