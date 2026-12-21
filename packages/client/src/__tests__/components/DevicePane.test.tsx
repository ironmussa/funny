import { afterEach, describe, expect, mock, test, vi } from 'bun:test';

import { internal, type DomainError } from '@funny/shared/errors';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { DeviceStatusDTO } from '@/lib/api/device';

import { renderWithProviders } from '../helpers/render';

const mockStatus = vi.fn((): ResultAsync<DeviceStatusDTO, DomainError> =>
  okAsync({
    available: true,
    adbPath: '/sdk/platform-tools/adb',
    emulatorPath: '/sdk/emulator/emulator',
    devices: [
      {
        serial: 'emulator-5554',
        state: 'device',
        model: 'Pixel_8',
        isEmulator: true,
      },
    ],
    avds: ['Pixel_8_API_35'],
  }),
);
const mockStart = vi.fn(() => okAsync({ ok: true, pid: 1234 }));
const mockStop = vi.fn(() => okAsync({ ok: true }));
const mockInput = vi.fn(() => okAsync({ ok: true }));
const mockLogs = vi.fn(() => okAsync({ logs: '12-20 23:00:00 E MyApp: test error' }));

mock.module('@/lib/api/device', () => ({
  deviceApi: {
    status: mockStatus,
    start: mockStart,
    stop: mockStop,
    input: mockInput,
    logs: mockLogs,
    screenUrl: (serial: string, nonce: number) => `/api/device/screen?serial=${serial}&t=${nonce}`,
  },
}));

const { DevicePane } = await import('@/components/DevicePane');

afterEach(() => {
  cleanup();
  mockStatus.mockClear();
  mockStart.mockClear();
  mockStop.mockClear();
  mockInput.mockClear();
  mockLogs.mockClear();
});

describe('DevicePane', () => {
  test('renders live screen, hardware buttons, and toggles logcat for a connected emulator', async () => {
    renderWithProviders(<DevicePane />);

    const img = await screen.findByTestId('device-screen-img');
    expect(img).toHaveAttribute('src', '/api/device/screen?serial=emulator-5554&t=0');

    fireEvent.click(screen.getByTestId('device-key-back'));
    await waitFor(() => {
      expect(mockInput).toHaveBeenCalledWith({
        serial: 'emulator-5554',
        action: 'key',
        key: 'back',
      });
    });

    fireEvent.click(screen.getByTestId('device-logcat-toggle'));
    expect(await screen.findByTestId('device-logcat-panel')).toBeInTheDocument();
    expect(await screen.findByText(/test error/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('device-stop-btn'));
    await waitFor(() => expect(mockStop).toHaveBeenCalledWith('emulator-5554'));
  });

  test('a failed status check shows its error and a retry, not a missing SDK', async () => {
    mockStatus.mockReturnValueOnce(errAsync(internal('Not found')));
    renderWithProviders(<DevicePane />);

    expect(await screen.findByTestId('device-pane-check-failed')).toBeInTheDocument();
    expect(screen.getByText('Not found')).toBeInTheDocument();
    expect(screen.queryByTestId('device-pane-unavailable')).toBeNull();

    fireEvent.click(screen.getByTestId('device-pane-retry'));
    expect(await screen.findByTestId('device-screen-img')).toBeInTheDocument();
  });

  test('a device that comes online after the panel opened appears without a refresh', async () => {
    mockStatus.mockReturnValueOnce(
      okAsync({
        available: true,
        adbPath: '/sdk/platform-tools/adb',
        emulatorPath: '/sdk/emulator/emulator',
        devices: [],
        avds: ['Pixel_8_API_35'],
      }),
    );
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-avd-list')).toBeInTheDocument();

    // The next check (the default mock) finds the booted emulator.
    expect(
      await screen.findByTestId('device-screen-img', {}, { timeout: 5_000 }),
    ).toBeInTheDocument();
  }, 10_000);

  test('lists available AVDs with Start buttons when no device is online', async () => {
    mockStatus.mockReturnValueOnce(
      okAsync({
        available: true,
        adbPath: '/sdk/platform-tools/adb',
        emulatorPath: '/sdk/emulator/emulator',
        devices: [],
        avds: ['Pixel_8_API_35'],
      }),
    );

    renderWithProviders(<DevicePane />);

    const startBtn = await screen.findByTestId('device-start-avd-Pixel_8_API_35');
    fireEvent.click(startBtn);
    await waitFor(() => expect(mockStart).toHaveBeenCalledWith('Pixel_8_API_35'));
  });

  test('shows unavailable state when adb is not installed', async () => {
    mockStatus.mockReturnValueOnce(
      okAsync({
        available: false,
        adbPath: null,
        emulatorPath: null,
        devices: [],
        avds: [],
      }),
    );

    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-pane-unavailable')).toBeInTheDocument();
  });
});
