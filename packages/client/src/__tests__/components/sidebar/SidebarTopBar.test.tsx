import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { useGridSizeControl } from '@/components/live-columns/grid-size-control';
import { SidebarTopBar } from '@/components/sidebar/SidebarTopBar';
import { useActivitySortStore } from '@/stores/activity-sort-store';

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
    useGridSizeControl.setState({ size: null });
    useActivitySortStore.getState().setSort('activity');
  });

  test('it holds only the menu; the rest is in the app toolbar', () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    expect(screen.getAllByRole('button').map((button) => button.dataset.testid)).toEqual([
      'sidebar-list-menu',
    ]);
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
    useGridSizeControl.setState({ size: { cols: 2, rows: 1, onChange } });
    renderWithProviders(<SidebarTopBar />, { route: '/' });
    await openSubmenu('sidebar-grid-size');
    fireEvent.click(screen.getByTestId('grid-size-3x2'));
    expect(onChange).toHaveBeenCalledWith(3, 2);
  });
});
