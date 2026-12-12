import { beforeEach, describe, expect, test } from 'bun:test';

import {
  type WorkbenchDock,
  attachWorkbenchDock,
  closeTool,
  enableWorkbench,
  isToolOpen,
  openTool,
  resetWorkbenchControllerForTests,
  toggleTool,
  toolOfPanelId,
  toolPanelId,
} from '@/components/workbench/workbench-controller';
import { useUIStore } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

/** An in-memory dock: an ordered list of panels and one active panel. */
function fakeDock() {
  let panels: string[] = [];
  let active: string | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const adds: Array<{ id: string; area: string; replace?: string }> = [];
  const dock: WorkbenchDock = {
    panels: () => panels.map((id) => ({ id, active: id === active })),
    add: ({ id, area, replace }) => {
      adds.push({ id, area, replace });
      const at = replace ? panels.indexOf(replace) : -1;
      if (at >= 0) panels.splice(at, 1, id);
      else panels.push(id);
      active = id;
      emit();
    },
    focus: (id) => {
      active = id;
      emit();
    },
    close: (id) => {
      panels = panels.filter((p) => p !== id);
      if (active === id) active = panels.at(-1) ?? null;
      emit();
    },
    onDidChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    dock,
    adds,
    ids: () => [...panels],
    active: () => active,
    // A panel the user adds by hand (e.g. a New tab).
    userAdd: (id: string) => {
      panels.push(id);
      active = id;
      emit();
    },
  };
}

let counter = 0;
beforeEach(() => {
  counter = 0;
  resetWorkbenchControllerForTests({ instanceIds: () => `i${++counter}` });
});

describe('panel ids', () => {
  test('round-trip singletons and instances, and ignore launchers', () => {
    expect(toolOfPanelId(toolPanelId('changes'))).toEqual({ toolId: 'changes' });
    expect(toolOfPanelId(toolPanelId('browser', 'a1'))).toEqual({
      toolId: 'browser',
      instanceId: 'a1',
    });
    expect(toolOfPanelId('tool:launcher:1')).toBeUndefined();
    expect(toolOfPanelId('right:changes')).toBeUndefined();
  });
});

describe('workbench backend', () => {
  beforeEach(() => {
    enableWorkbench();
  });

  test('a singleton opens once and is focused on the second open', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    openTool('prs');
    openTool('changes');
    expect(f.ids()).toEqual(['tool:changes', 'tool:prs']);
    expect(f.active()).toBe('tool:changes');
  });

  test('a multi-instance tool opens a new tab each time', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('browser');
    openTool('browser');
    expect(f.ids()).toEqual(['tool:browser:i1', 'tool:browser:i2']);
  });

  test('the terminal goes to the bottom area, the others to the right', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('terminal', { instanceId: 't1' });
    openTool('files');
    expect(f.adds.map((a) => [a.id, a.area])).toEqual([
      ['tool:terminal:t1', 'bottom'],
      ['tool:files', 'right'],
    ]);
  });

  test('choosing a tool in a New tab takes its place', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    f.userAdd('tool:launcher:1');
    openTool('actions', { replace: 'tool:launcher:1' });
    expect(f.adds.at(-1)).toMatchObject({ id: 'tool:actions', replace: 'tool:launcher:1' });
    expect(f.ids()).toEqual(['tool:changes', 'tool:actions']);
  });

  test('choosing an open singleton in a New tab focuses it and closes the New tab', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    f.userAdd('tool:launcher:1');
    openTool('changes', { replace: 'tool:launcher:1' });
    expect(f.ids()).toEqual(['tool:changes']);
    expect(f.active()).toBe('tool:changes');
  });

  test('intents before the dock attaches are queued and run on attach', () => {
    openTool('files');
    openTool('stash');
    const f = fakeDock();
    expect(f.ids()).toEqual([]);
    attachWorkbenchDock(f.dock);
    expect(f.ids()).toEqual(['tool:files', 'tool:stash']);
  });

  test('the mirror follows the dock, including changes made by the user', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    f.userAdd('tool:launcher:2');
    expect(useWorkbenchStore.getState().openPanelIds).toEqual(['tool:changes', 'tool:launcher:2']);
    expect(useWorkbenchStore.getState().activePanelId).toBe('tool:launcher:2');
    expect(isToolOpen('changes')).toBe(true);
    closeTool('changes');
    expect(isToolOpen('changes')).toBe(false);
  });

  test('the shortcut closes the active singleton and focuses one behind another tab', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('prs');
    openTool('files');
    toggleTool('prs');
    expect(f.active()).toBe('tool:prs');
    toggleTool('prs');
    expect(f.ids()).toEqual(['tool:files']);
  });
});

describe('legacy backend', () => {
  test('a git tool opens its review group on its sub-tab', () => {
    useUIStore.getState().closeRightPanel();
    openTool('actions');
    const ui = useUIStore.getState();
    expect(ui.openPanels.right).toBe('github');
    expect(ui.reviewSubTab).toBe('ci');
    expect(isToolOpen('actions')).toBe(true);
    toggleTool('actions');
    expect(useUIStore.getState().openPanels.right).toBeUndefined();
  });

  test('comments open as their right panel', () => {
    openTool('comments');
    expect(useUIStore.getState().openPanels.right).toBe('comments');
  });
});
