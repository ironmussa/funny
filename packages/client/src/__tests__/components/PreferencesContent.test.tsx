import { afterEach, beforeEach, describe, expect, spyOn, test, vi, mock } from 'bun:test';

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { installTestDataLayer } from '../helpers/data-layer-harness';
import { mockT } from '../helpers/mock-i18n';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const mocks = (() => ({
  getProfile: vi.fn(),
  getSmtpSettings: vi.fn(),
  updateProfile: vi.fn(),
  updateSmtpSettings: vi.fn(),
  testSmtpSettings: vi.fn(),
  isAdmin: true,
}))();

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en', options: { resources: { en: {} } }, changeLanguage: vi.fn() },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

mock.module('@/lib/api', () => ({
  api: {
    getProfile: mocks.getProfile,
    getSmtpSettings: mocks.getSmtpSettings,
    getGithubAppStatus: () => okAsync({ configured: false, source: 'none' }),
    updateProfile: mocks.updateProfile,
    updateSmtpSettings: mocks.updateSmtpSettings,
    testSmtpSettings: mocks.testSmtpSettings,
    allowedBrowseRoots: () => okAsync({ roots: [], home: '/home/me' }),
  },
}));

// Provider keys come from the profile query, which calls profileApi directly.
mock.module('@/lib/api/profile', () => ({
  profileApi: { getProfile: mocks.getProfile, updateProfile: mocks.updateProfile },
}));

mock.module('@/stores/auth-store', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) =>
    sel({ user: { role: mocks.isAdmin ? 'admin' : 'user' } }),
}));

import { PreferencesContent } from '@/components/general-settings/PreferencesContent';
import { systemApi } from '@/lib/api/system';
import { useSettingsStore } from '@/stores/settings-store';

const desktopSpies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of desktopSpies.splice(0)) spy.mockRestore();
});

describe('PreferencesContent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopSpies.push(
      spyOn(systemApi, 'desktopAvailability').mockReturnValue(
        okAsync({ available: false, platform: 'linux' }) as never,
      ),
    );
    installTestDataLayer();
    mocks.isAdmin = true;
    mocks.getProfile.mockReturnValue(okAsync({ providerKeys: { github: true } }));
    mocks.getSmtpSettings.mockReturnValue(
      okAsync({
        host: 'smtp.example.com',
        port: '587',
        user: 'me',
        from: 'noreply@example.com',
        hasPassword: false,
        source: 'database',
      }),
    );
    useSettingsStore.setState({ fetchAvailableShells: vi.fn(async () => {}) });
  });

  test('general page renders the editor, shell and notification rows', async () => {
    renderWithProviders(<PreferencesContent activePreferencesPage="general" />);
    await flushAsyncUpdates();
    expect(screen.getByTestId('preferences-editor-select')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-language-select')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-shell-select')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-notifications-toggle')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-notifications-sound-toggle')).toBeInTheDocument();
    expect(useSettingsStore.getState().fetchAvailableShells).toHaveBeenCalled();
  });

  test('appearance page renders every theme card', async () => {
    renderWithProviders(<PreferencesContent activePreferencesPage="appearance" />);
    await flushAsyncUpdates();
    expect(screen.getByTestId('preferences-theme-one-dark')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-theme-monochrome-dark')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-font-size-select')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-project-threads-limit-select')).toHaveTextContent('8');
  });

  test('github page shows the clear button once a token is stored', async () => {
    renderWithProviders(<PreferencesContent activePreferencesPage="github" />);
    expect(await screen.findByTestId('preferences-clear-token')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-save-token')).toBeDisabled();
    // The browser must not fill in the password of the user's funny account.
    expect(screen.getByTestId('preferences-github-token')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    fireEvent.change(screen.getByTestId('preferences-github-token'), {
      target: { value: 'ghp_x' },
    });
    expect(screen.getByTestId('preferences-save-token')).toBeEnabled();
  });

  test('github page says whether a token is saved', async () => {
    const page = <PreferencesContent activePreferencesPage="github" />;
    const { unmount } = renderWithProviders(page);
    expect(await screen.findByTestId('preferences-github-token-status')).toHaveTextContent(
      'profile.tokenStatusSaved',
    );
    expect(screen.getByTestId('preferences-github-token')).toHaveAttribute(
      'placeholder',
      'profile.tokenReplace',
    );
    unmount();

    installTestDataLayer();
    mocks.getProfile.mockReturnValue(okAsync({ providerKeys: {} }));
    renderWithProviders(page);
    expect(await screen.findByTestId('preferences-github-token-status')).toHaveTextContent(
      'profile.tokenStatusNone',
    );
    expect(screen.queryByTestId('preferences-clear-token')).toBeNull();
  });

  test('email page is filled from the stored SMTP settings', async () => {
    renderWithProviders(<PreferencesContent activePreferencesPage="email" />);
    await waitFor(() =>
      expect(screen.getByTestId('preferences-smtp-host')).toHaveValue('smtp.example.com'),
    );
    expect(screen.getByTestId('preferences-smtp-status')).toHaveTextContent('Configured');
  });

  test('admin-only pages are refused for non-admins', async () => {
    mocks.isAdmin = false;
    renderWithProviders(<PreferencesContent activePreferencesPage="email" />);
    await flushAsyncUpdates();
    expect(screen.getByTestId('preferences-admin-only')).toBeInTheDocument();
    expect(screen.queryByTestId('preferences-smtp-host')).not.toBeInTheDocument();
  });
});
