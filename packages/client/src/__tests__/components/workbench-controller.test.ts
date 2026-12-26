import { beforeEach, describe, expect, test } from 'bun:test';

import {
  type WorkbenchDock,
  attachWorkbenchDock,
  closeTool,
  closeWorkbenchPanel,
  enableWorkbench,
  openLauncher,
  setWorkbenchShown,
  suspendWorkbench,
  toggleWorkbench,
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
  const shownCalls: boolean[] = [];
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
    addLauncher: (id) => {
      panels.push(id);
      active = id;
      emit();
    },
    setShown: (shown) => {
      shownCalls.push(shown);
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
    shownCalls,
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

  test('the browser is a singleton: the thread has one', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('browser');
    openTool('browser');
    expect(f.ids()).toEqual(['tool:browser']);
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
    openTool('terminal');
    openTool('terminal');
    expect(f.ids()).toEqual(['tool:terminal:i1', 'tool:terminal:i2']);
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

  test('toggling the active singleton while hidden reveals the workbench instead of closing', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    setWorkbenchShown(false);
    toggleTool('changes');
    expect(useWorkbenchStore.getState().shown).toBe(true);
    expect(f.ids()).toEqual(['tool:changes']);
  });

  test('attaching a dock prunes retired tool tabs while keeping registered tools and launchers', () => {
    const f = fakeDock();
    f.userAdd('tool:changes');
    f.userAdd('tool:code-tour');
    f.userAdd('tool:launcher:1');
    attachWorkbenchDock(f.dock);
    expect(f.ids()).toEqual(['tool:changes', 'tool:launcher:1']);
  });
});

describe('launcher and visibility', () => {
  beforeEach(() => {
    enableWorkbench();
  });

  test('closing the last tool tab leaves a New tab; closing it hides the workbench', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    expect(useWorkbenchStore.getState().shown).toBe(true);
    closeTool('changes');
    expect(f.ids()).toEqual(['tool:launcher:1']);
    closeWorkbenchPanel('tool:launcher:1');
    expect(f.ids()).toEqual([]);
    expect(useWorkbenchStore.getState().shown).toBe(false);
  });

  test('the bottom terminal does not count as the right workbench', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('terminal', { instanceId: 't1' });
    expect(useWorkbenchStore.getState().shown).toBe(false);
  });

  test('hiding keeps the tabs; showing brings them back', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    openTool('files');
    setWorkbenchShown(false);
    expect(f.ids()).toEqual(['tool:changes', 'tool:files']);
    expect(useWorkbenchStore.getState().shown).toBe(false);
    toggleWorkbench();
    expect(useWorkbenchStore.getState().shown).toBe(true);
    expect(f.shownCalls.slice(-2)).toEqual([false, true]);
    expect(f.ids()).toEqual(['tool:changes', 'tool:files']);
  });

  test('showing an empty workbench opens the launcher', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    toggleWorkbench();
    expect(f.ids()).toEqual(['tool:launcher:1']);
    expect(useWorkbenchStore.getState().shown).toBe(true);
  });

  test('opening a tool while the workbench is hidden shows it', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    setWorkbenchShown(false);
    openTool('prs');
    expect(useWorkbenchStore.getState().shown).toBe(true);
    expect(f.shownCalls.at(-1)).toBe(true);
  });

  test('a view without a workbench keeps it hidden while its tools are restored', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    setWorkbenchShown(false);
    suspendWorkbench(true);
    const before = f.shownCalls.length;
    setWorkbenchShown(true);
    openTool('prs');
    expect(f.shownCalls.slice(before)).not.toContain(true);
    // Leaving that view shows it, as it was restored.
    suspendWorkbench(false);
    expect(f.shownCalls.at(-1)).toBe(true);
    expect(f.ids()).toEqual(['tool:changes', 'tool:prs']);
  });

  test('+ adds a New tab beside the open tools', () => {
    const f = fakeDock();
    attachWorkbenchDock(f.dock);
    openTool('changes');
    openLauncher();
    openLauncher();
    expect(f.ids()).toEqual(['tool:changes', 'tool:launcher:1', 'tool:launcher:2']);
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
