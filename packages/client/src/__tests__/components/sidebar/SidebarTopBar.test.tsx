import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';

import { useGridSizeControl } from '@/components/live-columns/grid-size-control';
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

async function openMenu(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
  await flushAsyncUpdates();
}

describe('SidebarTopBar', () => {
  beforeEach(() => {
    useGridSizeControl.setState({ size: null });
    useActivitySortStore.getState().setSort('activity');
  });

  test('it holds the search and the sort; the rest is in the app toolbar', () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    expect(screen.getAllByRole('button').map((button) => button.dataset.testid)).toEqual([
      'sidebar-search',
      'sidebar-sort',
    ]);
  });

  test('the search opens the thread search popup, like Ctrl+Shift+L', () => {
    useUIStore.setState({ threadSearchOpen: false, commandPaletteOpen: true });
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    fireEvent.click(screen.getByTestId('sidebar-search'));
    expect(useUIStore.getState().threadSearchOpen).toBe(true);
    expect(useUIStore.getState().commandPaletteOpen).toBe(false);
    act(() => useUIStore.setState({ threadSearchOpen: false }));
  });

  test('it offers the grid size only while a grid is shown', () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    expect(screen.queryByTestId('sidebar-grid-size')).toBeNull();
  });

  test('it sorts the Activity section', async () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    await openMenu('sidebar-sort');
    fireEvent.click(screen.getByTestId('sidebar-sort-title'));
    expect(useActivitySortStore.getState().sort).toBe('title');
  });

  test('it changes the size of the grid', async () => {
    const onChange = mock((_cols: number, _rows: number) => {});
    useGridSizeControl.setState({ size: { cols: 2, rows: 1, onChange } });
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    await openMenu('sidebar-grid-size');
    fireEvent.click(screen.getByTestId('grid-size-3x2'));
    expect(onChange).toHaveBeenCalledWith(3, 2);
  });
});
