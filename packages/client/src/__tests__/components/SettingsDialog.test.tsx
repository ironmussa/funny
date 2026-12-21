import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useNavigate } from 'react-router-dom';

mock.module('@/components/PreferencesPanel', () => ({
  PreferencesPanelBody: () => <div data-testid="preferences-nav" />,
}));
mock.module('@/components/SettingsPanel', () => ({
  SettingsPanelBody: () => <div data-testid="project-settings-nav" />,
}));
mock.module('@/components/GeneralSettingsView', () => ({
  GeneralSettingsView: () => <div data-testid="preferences-page" />,
}));
mock.module('@/components/SettingsDetailView', () => ({
  SettingsDetailView: () => <div data-testid="project-settings-page" />,
}));

const { SettingsDialog } = await import('@/components/settings/SettingsDialog');
const { SidebarProvider } = await import('@/components/ui/sidebar');
const { useUIStore } = await import('@/stores/ui-store');

const probe: { navigate: ((path: string) => void) | null } = { navigate: null };
function NavigateProbe() {
  const navigate = useNavigate();
  useEffect(() => {
    probe.navigate = navigate;
  }, [navigate]);
  return null;
}

function renderDialog() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <SidebarProvider>
        <NavigateProbe />
        <SettingsDialog />
      </SidebarProvider>
    </MemoryRouter>,
  );
}

describe('SettingsDialog', () => {
  beforeEach(() => useUIStore.getState().closeSettings());
  afterEach(() => useUIStore.getState().closeSettings());

  test('shows Preferences when opened with openPreferences', async () => {
    useUIStore.getState().openPreferences('general');
    renderDialog();

    expect(await screen.findByTestId('settings-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-nav')).toBeInTheDocument();
    expect(await screen.findByTestId('preferences-page')).toBeInTheDocument();
    expect(screen.queryByTestId('project-settings-nav')).not.toBeInTheDocument();
  });

  test('shows project settings when opened with openProjectSettings', async () => {
    useUIStore.getState().openProjectSettings(null, 'general');
    renderDialog();

    expect(await screen.findByTestId('project-settings-nav')).toBeInTheDocument();
    expect(await screen.findByTestId('project-settings-page')).toBeInTheDocument();
  });

  test('Escape closes it', async () => {
    useUIStore.getState().openPreferences('general');
    renderDialog();
    const dialog = await screen.findByTestId('settings-dialog');

    fireEvent.keyDown(dialog, { key: 'Escape' });

    expect(useUIStore.getState().generalSettingsOpen).toBe(false);
  });

  test('a navigation of the page under it closes it', async () => {
    useUIStore.getState().openPreferences('general');
    renderDialog();
    await screen.findByTestId('settings-dialog');

    act(() => probe.navigate?.('/projects/p1'));

    expect(useUIStore.getState().generalSettingsOpen).toBe(false);
  });
});
