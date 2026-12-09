import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { SidebarTopBar } from '@/components/sidebar/SidebarTopBar';
import { useUIStore } from '@/stores/ui-store';

import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('SidebarTopBar', () => {
  beforeEach(() => {
    useUIStore.setState({ threadSearchOpen: false, commandPaletteOpen: true });
  });

  test('the search button opens the thread search popup, like Ctrl+Shift+L', () => {
    renderWithProviders(<SidebarTopBar />, { route: '/' });

    fireEvent.click(screen.getByTestId('sidebar-search'));

    const ui = useUIStore.getState();
    expect(ui.threadSearchOpen).toBe(true);
    expect(ui.commandPaletteOpen).toBe(false);
  });
});
