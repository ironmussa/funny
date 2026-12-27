import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import type { DeviceReservations } from '@funny/shared/device-reservations';
import { internal, type DomainError } from '@funny/shared/errors';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import { renderWithProviders } from '../helpers/render';

const answer = (): ResultAsync<{ ok: boolean }, DomainError> => okAsync({ ok: true });
const mockRelease = vi.fn((_serial: string) => answer());
const mockLeaveLine = vi.fn((_threadId: string) => answer());
mock.module('@/lib/api/device', () => ({
  deviceApi: { release: mockRelease, leaveLine: mockLeaveLine },
}));
const { DeviceReservationsSection } =
  await import('@/components/device-panel/DeviceReservationsSection');

const RESERVATIONS: DeviceReservations = {
  limit: 2,
  running: 1,
  leases: [
    {
      serial: 'emulator-5554',
      avd: 'Pixel',
      state: 'ready',
      since: 0,
      startedForAgent: true,
      threadId: 'a',
      title: 'Fix the menu',
    },
  ],
  line: [
    { threadId: 'b', title: 'Check the ads', avd: 'Pixel', since: 0 },
    { threadId: 'c', title: 'Sound settings', avd: 'Pixel', since: 0 },
  ],
};
const onChanged = vi.fn();
const show = (reservations: DeviceReservations) =>
  renderWithProviders(
    <DeviceReservationsSection reservations={reservations} onChanged={onChanged} />,
  );

beforeEach(() => {
  mockRelease.mockReset().mockImplementation(answer);
  mockLeaveLine.mockReset().mockImplementation(answer);
  onChanged.mockClear();
});
afterEach(cleanup);

test('shows the holder, the line in order and how many emulators run', () => {
  show(RESERVATIONS);
  expect(screen.getByTestId('device-emulator-count')).toHaveTextContent('Emulators: 1 of 2');
  const holder = screen.getByTestId('device-reservation-emulator-5554');
  expect(within(holder).getByRole('link', { name: 'Fix the menu' })).toHaveAttribute(
    'href',
    expect.stringContaining('thread=a'),
  );
  const line = within(screen.getByTestId('device-line')).getAllByRole('listitem');
  expect(line.map((row) => row.textContent)).toEqual(['1.Check the ads', '2.Sound settings']);
});

test('shows nothing while no thread uses a device', () => {
  show({ ...RESERVATIONS, leases: [], line: [] });
  expect(screen.queryByTestId('device-reservations')).toBeNull();
});

test('releases a device and takes a thread out of the line', async () => {
  show(RESERVATIONS);
  fireEvent.click(screen.getByTestId('device-reservation-emulator-5554-end'));
  expect(mockRelease).toHaveBeenCalledWith('emulator-5554');
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId('device-line-c-end'));
  expect(mockLeaveLine).toHaveBeenCalledWith('c');
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
});

test('a refused release leaves the row usable', async () => {
  mockRelease.mockImplementation(() => errAsync(internal('No thread is using it.')));
  show(RESERVATIONS);
  const button = screen.getByTestId('device-reservation-emulator-5554-end');
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(onChanged).not.toHaveBeenCalled();
});
