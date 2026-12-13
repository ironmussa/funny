import { beforeEach, describe, expect, test } from 'bun:test';

import {
  attachWorkbenchDock,
  enableWorkbench,
  isToolOpen,
  resetWorkbenchControllerForTests,
  setWorkbenchShown,
} from '@/components/workbench/workbench-controller';
import { syncPanelParam, syncTabParam } from '@/hooks/use-thread-project-sync';
import { useUIStore } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';
import { memoryWorkbenchDock } from '@/test-fixtures/workbench-dock';

const ui = () => useUIStore.getState();

describe('?panel= and ?tab= (tool-panels)', () => {
  beforeEach(() => {
    useUIStore.setState({ openPanels: {}, testRunnerOpen: false, reviewSubTab: 'changes' });
  });

  test.each(['review', 'github', 'comments', 'activity'] as const)(
    '?panel=%s opens that panel on the right',
    (id) => {
      syncPanelParam(`?panel=${id}`, ui());
      expect(ui().openPanels.right).toBe(id);
    },
  );

  test('?panel=tests opens the test runner view, not a panel', () => {
    syncPanelParam('?panel=tests', ui());
    expect(ui().testRunnerOpen).toBe(true);
    expect(ui().openPanels.right).toBeUndefined();
  });

  test('?panel=files and ?panel=lanes open workbench tabs and leave the others alone', () => {
    resetWorkbenchControllerForTests();
    const detach = enableWorkbench(['changes', 'files', 'lanes']);
    const fake = memoryWorkbenchDock();
    attachWorkbenchDock(fake.dock);
    syncPanelParam('?panel=changes', ui());
    syncPanelParam('?panel=files', ui());
    syncPanelParam('?panel=lanes', ui());
    expect(isToolOpen('changes')).toBe(true);
    expect(isToolOpen('files')).toBe(true);
    expect(isToolOpen('lanes')).toBe(true);

    // ?panel= on an already-open background tab focuses it and reveals a hidden workbench.
    setWorkbenchShown(false);
    syncPanelParam('?panel=changes', ui());
    expect(useWorkbenchStore.getState().shown).toBe(true);
    expect(useWorkbenchStore.getState().activePanelId).toBe('tool:changes');
    detach();
    resetWorkbenchControllerForTests();
  });

  test('an unknown panel changes nothing', () => {
    useUIStore.setState({ openPanels: { right: 'comments' } });
    syncPanelParam('?panel=nope', ui());
    expect(ui().openPanels.right).toBe('comments');
  });

  test('?panel=review&tab=graph opens review on its History tab', () => {
    syncPanelParam('?panel=review&tab=graph', ui());
    syncTabParam('?panel=review&tab=graph', ui());
    expect(ui().openPanels.right).toBe('review');
    expect(ui().reviewSubTab).toBe('graph');
  });

  test.each([
    ['changes', 'review', 'changes'],
    ['history', 'review', 'graph'],
    ['actions', 'github', 'ci'],
    ['prs', 'github', 'prs'],
  ] as const)('?panel=%s opens that tool (unified-tool-workbench)', (param, group, tab) => {
    syncPanelParam(`?panel=${param}`, ui());
    expect(ui().openPanels.right).toBe(group);
    expect(ui().reviewSubTab).toBe(tab);
  });

  test('?panel=review keeps the sub-tab the user chose while the group is open', () => {
    useUIStore.setState({ openPanels: { right: 'review' }, reviewSubTab: 'stash' });
    syncPanelParam('?panel=review', ui());
    expect(ui().reviewSubTab).toBe('stash');
  });

  test('?tab=issues opens the GitHub panel on its Issues tab', () => {
    syncTabParam('?tab=issues', ui());
    expect(ui().openPanels.right).toBe('github');
    expect(ui().reviewSubTab).toBe('issues');
  });
});
