/** The question about the helper app of a phone (openspec `agent-device-engine`, D11). */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { KnownPhone, PhoneHelperState } from '@funny/shared/phone-connect';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { renderWithProviders } from '../helpers/render';

const setPhoneHelper = vi.fn((_id: string, _keep: boolean) => okAsync({ helper: 'installing' }));
mock.module('@/lib/api/device', () => ({ deviceApi: { setPhoneHelper } }));

const { PhoneHelperMenu, PhoneHelperNotice } =
  await import('@/components/device-panel/PhoneHelper');

const onAnswered = vi.fn();
const show = (helper?: PhoneHelperState) => {
  const phone: KnownPhone = {
    id: 'HW1',
    model: 'Pixel_10',
    lastConnectedAt: 1,
    connected: true,
    helper,
  };
  renderWithProviders(
    <>
      <PhoneHelperNotice phone={phone} onAnswered={onAnswered} />
      <PhoneHelperMenu phone={phone} onAnswered={onAnswered} />
    </>,
  );
};
const click = (id: string) => fireEvent.click(screen.getByTestId(`device-phone-helper-${id}`));

beforeEach(() => {
  setPhoneHelper.mockClear();
  onAnswered.mockClear();
});
afterEach(cleanup);

describe('PhoneHelper', () => {
  test.each([
    ['install', true],
    ['remove', false],
  ] as const)('asks in the open, and %s sends the answer', async (button, keep) => {
    show('unasked');
    expect(screen.queryByTestId('device-phone-helper-menu')).toBeNull();
    click(button);
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(setPhoneHelper).toHaveBeenCalledWith('HW1', keep);
  });

  test('while it installs there is nothing to press', () => {
    show('installing');
    expect(screen.getByTestId('device-phone-helper-installing')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('one that stays is taken off from the toolbar', async () => {
    show('kept');
    expect(screen.queryByTestId('device-phone-helper-kept')).toBeNull();
    click('menu');
    await screen.findByTestId('device-phone-helper-kept');
    expect(screen.queryByTestId('device-phone-helper-install')).toBeNull();
    click('remove');
    await waitFor(() => expect(setPhoneHelper).toHaveBeenCalledWith('HW1', false));
  });

  test('an older runner, which says nothing, asks nothing', () => {
    show(undefined);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
