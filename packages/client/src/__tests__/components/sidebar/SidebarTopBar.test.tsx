import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { useGridToolbarSlot } from '@/components/live-columns/grid-toolbar-slot';
import { SidebarTopBar } from '@/components/sidebar/SidebarTopBar';
import { useActivitySortStore } from '@/stores/activity-sort-store';
import { useUIStore } from '@/stores/ui-store';

import { mockT } from '../../helpers/mock-i18n';
import { flushAsyncUpdates, renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

async function openSubmenu(testId: string) {
  fireEvent.click(screen.getByTestId('sidebar-list-menu'));
  await flushAsyncUpdates();
  fireEvent.click(screen.getByTestId(testId));
  await flushAsyncUpdates();
}

describe('SidebarTopBar', () => {
  beforeEach(() => {
    useUIStore.setState({ threadSearchOpen: false, commandPaletteOpen: true });
    useGridToolbarSlot.setState({ size: null });
    useActivitySortStore.getState().setSort('activity');
  });

  test('the search button opens the thread search popup, like Ctrl+Shift+L', () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });

    fireEvent.click(screen.getByTestId('sidebar-search'));

    const ui = useUIStore.getState();
    expect(ui.threadSearchOpen).toBe(true);
    expect(ui.commandPaletteOpen).toBe(false);
  });

  test('add project is an icon in the header, not in the menu', async () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    expect(screen.getByTestId('sidebar-new-project')).toHaveAccessibleName('Add project');
    fireEvent.click(screen.getByTestId('sidebar-list-menu'));
    await flushAsyncUpdates();
    expect(screen.queryByRole('menuitem', { name: 'Add project' })).toBeNull();
  });

  test('the menu offers the grid size only while a grid is shown', async () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    fireEvent.click(screen.getByTestId('sidebar-list-menu'));
    await flushAsyncUpdates();
    expect(screen.queryByTestId('sidebar-grid-size')).toBeNull();
  });

  test('the menu sorts the Activity section', async () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    await openSubmenu('sidebar-sort');
    fireEvent.click(screen.getByTestId('sidebar-sort-title'));
    expect(useActivitySortStore.getState().sort).toBe('title');
  });

  test('the menu changes the size of the grid', async () => {
    const onChange = mock((_cols: number, _rows: number) => {});
    useGridToolbarSlot.setState({ size: { cols: 2, rows: 1, onChange } });
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    await openSubmenu('sidebar-grid-size');
    fireEvent.click(screen.getByTestId('grid-size-3x2'));
    expect(onChange).toHaveBeenCalledWith(3, 2);
  });
});
