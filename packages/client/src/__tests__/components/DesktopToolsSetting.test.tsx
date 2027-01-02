import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { DesktopAvailability, UserProfile } from '@funny/shared';
import { DEFAULT_AUTO_MODEL_LEVELS } from '@funny/shared/contracts/auto-model';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { mockT } from '../helpers/mock-i18n';

const updateProfile = vi.fn();
mock.module('@/lib/api/profile', () => ({
  profileApi: { getProfile: vi.fn(), updateProfile, completeSetup: vi.fn() },
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
let availability: { availability?: DesktopAvailability; loading: boolean; failed: boolean } = {
  loading: true,
  failed: false,
};
mock.module('@/data/runner/hooks', () => ({ useDesktopAvailability: () => availability }));

import { DesktopToolsSetting } from '@/components/settings/DesktopToolsSetting';
import { DeviceEmulatorsSetting } from '@/components/settings/DeviceEmulatorsSetting';
import { ThreadMessageLimitsSetting } from '@/components/settings/ThreadMessageLimitsSetting';
import { profileQuery, writeProfile } from '@/data/profile/queries';
import { getDataLayer } from '@/data/runtime';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

function profile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'p1',
    userId: 'user-1',
    gitName: null,
    gitEmail: null,
    providerKeys: {},
    hasGithubToken: false,
    hasAssemblyaiKey: false,
    setupCompleted: true,
    defaultEditor: null,
    useInternalEditor: null,
    terminalShell: null,
    toolPermissions: null,
    theme: null,
    utilityModel: null,
    threadRecapEnabled: true,
    threadRecapMinAbsenceMinutes: 5,
    desktopToolsEnabled: false,
    desktopFramesEnabled: true,
    desktopCursorEnabled: true,
    desktopHeadedEnabled: false,
    deviceMaxEmulators: 1,
    autoModelLevels: DEFAULT_AUTO_MODEL_LEVELS,
    threadMessageLimits: { chainDepth: 10, perHour: 20, held: 5, length: 20_000 },
    agentThreadModels: null,
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
    ...overrides,
  };
}

const cached = () => getDataLayer().queryClient.getQueryData<UserProfile>(profileQuery().queryKey);

beforeEach(() => {
  updateProfile.mockReset();
  availability = { loading: true, failed: false };
  installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

describe('DesktopToolsSetting', () => {
  test('off by default; turning it on saves desktopToolsEnabled', async () => {
    writeProfile(profile());
    updateProfile.mockReturnValue(okAsync(profile({ desktopToolsEnabled: true })));
    render(<DesktopToolsSetting />);

    const toggle = screen.getByTestId('settings-desktop-tools-toggle');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);

    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ desktopToolsEnabled: true }));
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(cached()?.desktopToolsEnabled).toBe(true);
  });

  test('screen captures: on by default, off while the tools are off, saved when turned off', async () => {
    writeProfile(profile());
    const { unmount } = render(<DesktopToolsSetting />);
    const off = screen.getByTestId('settings-desktop-frames-toggle');
    expect(off).toHaveAttribute('aria-checked', 'true');
    expect(off).toBeDisabled();
    unmount();

    writeProfile(profile({ desktopToolsEnabled: true }));
    updateProfile.mockReturnValue(
      okAsync(profile({ desktopToolsEnabled: true, desktopFramesEnabled: false })),
    );
    render(<DesktopToolsSetting />);
    const toggle = screen.getByTestId('settings-desktop-frames-toggle');
    expect(toggle).not.toBeDisabled();
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({ desktopFramesEnabled: false }),
    );
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
  });

  test("the agent's cursor on screen is on by default and follows the desktop tools", async () => {
    writeProfile(profile());
    const { unmount } = render(<DesktopToolsSetting />);
    const off = screen.getByTestId('settings-desktop-cursor-toggle');
    expect(off).toHaveAttribute('aria-checked', 'true');
    expect(off).toBeDisabled();
    unmount();

    writeProfile(profile({ desktopToolsEnabled: true }));
    updateProfile.mockReturnValue(
      okAsync(profile({ desktopToolsEnabled: true, desktopCursorEnabled: false })),
    );
    render(<DesktopToolsSetting />);
    const toggle = screen.getByTestId('settings-desktop-cursor-toggle');
    expect(toggle).not.toBeDisabled();
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({ desktopCursorEnabled: false }),
    );
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
  });

  test('headed actions (the real mouse and keyboard) are off by default and saved when turned on', async () => {
    writeProfile(profile({ desktopToolsEnabled: true }));
    updateProfile.mockReturnValue(
      okAsync(profile({ desktopToolsEnabled: true, desktopHeadedEnabled: true })),
    );
    render(<DesktopToolsSetting />);
    const toggle = screen.getByTestId('settings-desktop-headed-toggle');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);

    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ desktopHeadedEnabled: true }));
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
  });

  test('says why the runner cannot offer the tools', () => {
    writeProfile(profile());
    availability = {
      availability: { available: false, reason: 'not-installed', platform: 'linux' },
      loading: false,
      failed: false,
    };
    render(<DesktopToolsSetting />);
    expect(screen.getByText(/settings\.desktopToolsNotInstalled/)).toBeInTheDocument();
  });

  test('says the runner can offer them, with the session and version', () => {
    writeProfile(profile());
    availability = {
      availability: { available: true, platform: 'linux', session: 'wayland', version: '1.0.2' },
      loading: false,
      failed: false,
    };
    render(<DesktopToolsSetting />);
    expect(screen.getByText(/settings\.desktopToolsAvailable/)).toBeInTheDocument();
  });
});

describe('DeviceEmulatorsSetting', () => {
  test('shows the saved limit and saves another as a number', async () => {
    writeProfile(profile({ deviceMaxEmulators: 2 }));
    updateProfile.mockReturnValue(okAsync(profile({ deviceMaxEmulators: 4 })));
    render(<DeviceEmulatorsSetting />);

    const select = screen.getByTestId('settings-device-emulators');
    expect(select).toHaveTextContent('2');
    fireEvent.keyDown(select, { key: 'ArrowDown' });
    const option = await screen.findByTestId('settings-device-emulators-4');
    fireEvent.keyDown(option, { key: 'Enter' });

    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ deviceMaxEmulators: 4 }));
    await waitFor(() => expect(select).toHaveTextContent('4'));
  });
});

describe('ThreadMessageLimitsSetting', () => {
  test('shows the saved limits, one outside the choices included, and saves only the changed one', async () => {
    const limits = { chainDepth: 10, perHour: 42, held: 5, length: 20_000 };
    writeProfile(profile({ threadMessageLimits: limits }));
    updateProfile.mockReturnValue(
      okAsync(profile({ threadMessageLimits: { ...limits, chainDepth: 15 } })),
    );
    render(<ThreadMessageLimitsSetting />);

    expect(screen.getByTestId('settings-thread-message-per-hour')).toHaveTextContent('42');
    const select = screen.getByTestId('settings-thread-message-chain');
    expect(select).toHaveTextContent('10');
    fireEvent.keyDown(select, { key: 'ArrowDown' });
    const option = await screen.findByTestId('settings-thread-message-chain-15');
    fireEvent.keyDown(option, { key: 'Enter' });

    await waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith({ threadMessageLimits: { chainDepth: 15 } }),
    );
    await waitFor(() => expect(select).toHaveTextContent('15'));
  });
});
