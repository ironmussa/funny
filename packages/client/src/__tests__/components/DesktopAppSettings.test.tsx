import { describe, expect, test, vi, mock } from 'bun:test';

import type {
  DesktopCapability,
  DesktopSettingsSnapshot,
  DesktopSettingsUpdate,
  DesktopSettingsUpdateResult,
} from '@funny/client-core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { mockT } from '../helpers/mock-i18n';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
const toast = { success: vi.fn(), error: vi.fn() };
mock.module('@/components/ui/toast', () => ({ toast }));

import { DesktopAppSettings } from '@/components/settings/DesktopAppSettings';

const LOCAL: DesktopSettingsSnapshot = {
  serverMode: 'local',
  remoteServerUrl: null,
  localServerPort: 3001,
  startLocalRunner: true,
  embeddedBrowserEnabled: true,
};

function fakeDesktop(
  initial: DesktopSettingsSnapshot,
  answer?: (patch: DesktopSettingsUpdate) => DesktopSettingsUpdateResult,
) {
  let current = initial;
  const update = vi.fn(async (patch: DesktopSettingsUpdate) => {
    const result = answer?.(patch) ?? { ok: true as const, settings: { ...current, ...patch } };
    if (result.ok) current = result.settings;
    return result;
  });
  const desktop: DesktopCapability = {
    instanceId: 'inst-1',
    settings: { get: async () => current, update },
    browser: { setBounds: async () => {}, captureStill: async () => null },
  };
  return { desktop, update };
}

describe('DesktopAppSettings', () => {
  test('renders nothing outside the desktop app', () => {
    const { container } = render(<DesktopAppSettings desktop={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('turning the local runner off saves it in the app settings', async () => {
    const { desktop, update } = fakeDesktop(LOCAL);
    render(<DesktopAppSettings desktop={desktop} />);
    const toggle = await screen.findByTestId('settings-desktop-local-runner');
    fireEvent.click(toggle);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ startLocalRunner: false }));
    expect(toast.success).toHaveBeenCalled();
  });

  test('a remote server URL the app refuses shows its reason and saves nothing', async () => {
    const { desktop, update } = fakeDesktop(
      { ...LOCAL, serverMode: 'remote', remoteServerUrl: 'https://funny.example.com' },
      (patch) =>
        patch.remoteServerUrl === 'http://funny.example.com'
          ? {
              ok: false,
              error: 'Insecure http:// remote server URLs are only allowed on loopback.',
            }
          : { ok: true, settings: { ...LOCAL, ...patch } as DesktopSettingsSnapshot },
    );
    render(<DesktopAppSettings desktop={desktop} />);
    const input = await screen.findByTestId('settings-desktop-server-url');
    fireEvent.change(input, { target: { value: 'http://funny.example.com' } });
    fireEvent.click(screen.getByTestId('settings-desktop-server-save'));
    await waitFor(() => expect(screen.getByText(/only allowed on loopback/)).toBeInTheDocument());
    expect(update).toHaveBeenCalledWith({
      serverMode: 'remote',
      remoteServerUrl: 'http://funny.example.com',
    });
    expect(screen.getByTestId('settings-desktop-server-url')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  test('with a remote server the local runner switch is off limits', async () => {
    const { desktop } = fakeDesktop({
      ...LOCAL,
      serverMode: 'remote',
      remoteServerUrl: 'https://funny.example.com',
    });
    render(<DesktopAppSettings desktop={desktop} />);
    expect(await screen.findByTestId('settings-desktop-local-runner')).toBeDisabled();
    expect(screen.getByTestId('settings-desktop-server-url')).toHaveValue(
      'https://funny.example.com',
    );
  });
});
