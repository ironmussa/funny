/** The phones that were connected before (openspec `device-connect-phone`, D7). */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { DomainError } from '@funny/shared/errors';
import type { KnownPhone, PhoneReconnectAnswer } from '@funny/shared/phone-connect';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { okAsync, type ResultAsync } from 'neverthrow';

import { renderWithProviders } from '../helpers/render';

let answer: PhoneReconnectAnswer = { state: 'not-found' };
const reconnectPhone = vi.fn((_id: string): ResultAsync<PhoneReconnectAnswer, DomainError> =>
  okAsync(answer),
);
const forgetPhone = vi.fn((_id: string) => okAsync({ ok: true }));
mock.module('@/lib/api/device', () => ({ deviceApi: { reconnectPhone, forgetPhone } }));

const { KnownPhones } = await import('@/components/device-panel/KnownPhones');

const AWAY: KnownPhone = { id: 'HW1', model: 'Pixel_8', lastConnectedAt: 1, connected: false };
const onConnected = vi.fn();
const onForgotten = vi.fn();
const show = (phones: KnownPhone[]) =>
  renderWithProviders(
    <KnownPhones phones={phones} onConnected={onConnected} onForgotten={onForgotten} />,
  );
const click = (action: 'reconnect' | 'forget') =>
  fireEvent.click(screen.getByTestId(`device-known-phone-HW1-${action}`));

beforeEach(() => {
  for (const fn of [reconnectPhone, forgetPhone, onConnected, onForgotten]) fn.mockClear();
});
afterEach(cleanup);

describe('KnownPhones', () => {
  test('lists only the phones that are away', () => {
    show([AWAY, { ...AWAY, id: 'HW2', connected: true }]);
    expect(screen.getByTestId('device-known-phone-HW1')).toHaveTextContent('Pixel 8');
    expect(screen.queryByTestId('device-known-phone-HW2')).toBeNull();
    cleanup();
    show([{ ...AWAY, connected: true }]);
    expect(screen.queryByTestId('device-known-phones')).toBeNull();
  });

  test('a phone that comes back is shown', async () => {
    answer = { state: 'connected', serial: '192.168.1.5:41235' };
    show([AWAY]);
    click('reconnect');
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith('192.168.1.5:41235'));
  });

  test.each([['not-found'], ['not-connected']] as const)(
    'one that does not (%s) says what to do',
    async (state) => {
      answer = { state };
      show([AWAY]);
      click('reconnect');
      expect(await screen.findByTestId('device-known-phone-HW1-problem')).not.toBeEmptyDOMElement();
      expect(onConnected).not.toHaveBeenCalled();
    },
  );

  test('forgets a phone', async () => {
    show([AWAY]);
    click('forget');
    await waitFor(() => expect(onForgotten).toHaveBeenCalledTimes(1));
    expect(forgetPhone).toHaveBeenCalledWith('HW1');
  });
});
