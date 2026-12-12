import { beforeEach, describe, expect, test } from 'bun:test';

import { syncPanelParam, syncTabParam } from '@/hooks/use-thread-project-sync';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useUIStore } from '@/stores/ui-store';

const ui = () => useUIStore.getState();

describe('?panel= and ?tab= (tool-panels)', () => {
  beforeEach(() => {
    useUIStore.setState({ openPanels: {}, testRunnerOpen: false, reviewSubTab: 'changes' });
    useFilesPanelStore.setState({ open: false });
    useLanesPanelStore.setState({ open: false });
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

  test('?panel=files opens the Files dock and leaves the right panel alone', () => {
    useUIStore.setState({ openPanels: { right: 'review' } });
    syncPanelParam('?panel=files', ui());
    expect(useFilesPanelStore.getState().open).toBe(true);
    expect(ui().openPanels.right).toBe('review');
  });

  test('?panel=lanes opens the Factory lanes dock and leaves the right panel alone', () => {
    useUIStore.setState({ openPanels: { right: 'review' } });
    syncPanelParam('?panel=lanes', ui());
    expect(useLanesPanelStore.getState().open).toBe(true);
    expect(ui().openPanels.right).toBe('review');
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
