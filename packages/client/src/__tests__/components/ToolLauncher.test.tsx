import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { ToolLauncher } from '@/components/workbench/ToolLauncher';
import {
  type WorkbenchDock,
  attachWorkbenchDock,
  enableWorkbench,
  openTool,
  resetWorkbenchControllerForTests,
} from '@/components/workbench/workbench-controller';
import { useProjectStore } from '@/stores/project-store';
import { ThreadProvider } from '@/stores/thread-context';

/** A dock that records what the launcher asks for. */
function recordingDock() {
  const panels = ['tool:launcher:1'];
  const added: Array<{ id: string; replace?: string }> = [];
  const closed: string[] = [];
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const dock: WorkbenchDock = {
    panels: () => panels.map((id) => ({ id, active: false })),
    add: ({ id, replace }) => {
      added.push({ id, replace });
      panels.push(id);
      emit();
    },
    addLauncher: (id) => panels.push(id),
    focus: () => {},
    close: (id) => {
      closed.push(id);
      panels.splice(panels.indexOf(id), 1);
    },
    setShown: () => {},
    onDidChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { dock, added, closed };
}

function renderLauncher(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ThreadProvider threadId={null}>
        <ToolLauncher panelId="tool:launcher:1" />
      </ThreadProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // cmdk scrolls the selected item into view; jsdom has no layout.
  Element.prototype.scrollIntoView ??= () => {};
  resetWorkbenchControllerForTests();
  enableWorkbench();
  useProjectStore.setState({ selectedProjectId: 'p1' });
});
afterEach(cleanup);

describe('ToolLauncher (unified-tool-workbench)', () => {
  test('typing filters the tools and Enter turns the New tab into the chosen one', () => {
    const r = recordingDock();
    attachWorkbenchDock(r.dock);
    renderLauncher();
    const search = screen.getByTestId('tool-launcher-search');
    fireEvent.change(search, { target: { value: 'act' } });
    expect(screen.getByTestId('tool-launcher-item-actions')).toBeTruthy();
    expect(screen.queryByTestId('tool-launcher-item-stash')).toBeNull();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(r.added).toEqual([{ id: 'tool:actions', replace: 'tool:launcher:1' }]);
  });

  test('a keyword finds its tool (ci → Actions)', () => {
    attachWorkbenchDock(recordingDock().dock);
    renderLauncher();
    fireEvent.change(screen.getByTestId('tool-launcher-search'), { target: { value: 'ci' } });
    expect(screen.getByTestId('tool-launcher-item-actions')).toBeTruthy();
  });

  test('an open singleton is marked open', () => {
    const r = recordingDock();
    attachWorkbenchDock(r.dock);
    openTool('changes');
    renderLauncher();
    expect(screen.getByTestId('tool-launcher-item-changes').textContent).toContain('Open');
  });

  test('Escape closes the New tab', () => {
    const r = recordingDock();
    attachWorkbenchDock(r.dock);
    renderLauncher();
    fireEvent.keyDown(screen.getByTestId('tool-launcher-search'), { key: 'Escape' });
    expect(r.closed).toEqual(['tool:launcher:1']);
  });
});
