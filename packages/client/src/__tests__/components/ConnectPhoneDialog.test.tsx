/** The "Connect phone" dialog (openspec `device-connect-phone`, D5 and D10). */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { internal, type DomainError } from '@funny/shared/errors';
import type {
  PhonePairing,
  PhonePairingOverview,
  PhonePairingStart,
  PhonePairingStarted,
  PhonePairingState,
} from '@funny/shared/phone-connect';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import jsQR from 'jsqr';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import type { DeviceStatusDTO } from '@/lib/api/device';

import { renderWithProviders } from '../helpers/render';

const QR = 'WIFI:T:ADB;S:funny-0123456789ab;P:0123456789abcdef01234567;;';

/** The runner: one pairing, the phones it finds and the devices adb lists. */
const runner = {
  pairing: null as PhonePairing | null,
  overview: { discovery: true, host: 'studio-pc', phones: [] } as Omit<
    PhonePairingOverview,
    'pairing'
  >,
  devices: [] as DeviceStatusDTO['devices'],
  problems: [] as NonNullable<DeviceStatusDTO['phoneProblems']>,
  starts: 0,
};
/** The runner's pairing moves on; the dialog sees it at its next look. */
const become = (state: PhonePairingState, detail: Partial<PhonePairing> = {}) => {
  runner.pairing = { ...runner.pairing!, ...detail, state };
};

const begin = (body: PhonePairingStart): ResultAsync<PhonePairingStarted, DomainError> => {
  runner.pairing = { id: `p${++runner.starts}`, method: body.method, state: 'waiting' };
  return okAsync({ pairing: runner.pairing, ...(body.method === 'qr' && { qr: QR }) });
};
const startPairing = vi.fn(begin);
const cancelPairing = vi.fn((_id: string) => okAsync({ ok: true }));
const status = vi.fn((): ResultAsync<DeviceStatusDTO, DomainError> =>
  okAsync({
    available: true,
    adbPath: '/sdk/adb',
    emulatorPath: null,
    avds: [],
    devices: runner.devices,
    phoneProblems: runner.problems,
    phoneConnect: true,
  }),
);
mock.module('@/lib/api/device', () => ({
  deviceApi: {
    // Opened from the panel, no thread is named (the thread's card has its own test).
    startPairing: (body: PhonePairingStart) => startPairing(body),
    cancelPairing: (id: string) => cancelPairing(id),
    status,
    pairing: () => okAsync({ ...runner.overview, pairing: runner.pairing }),
  },
}));
// The dialog looks every second or two; here it looks at once, again and again.
mock.module('@/lib/visible-interval', () => ({
  setVisibleInterval: (tick: () => void) => {
    const id = setInterval(tick, 5);
    return () => clearInterval(id);
  },
}));

const { ConnectPhoneDialog } =
  await import('@/components/device-panel/connect-phone/ConnectPhoneDialog');

const onConnected = vi.fn();
const onOpenChange = vi.fn();
const show = (slowAfterMs?: number) =>
  renderWithProviders(
    <ConnectPhoneDialog
      open
      onOpenChange={onOpenChange}
      onConnected={onConnected}
      slowAfterMs={slowAfterMs}
    />,
  );
const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
const openTab = async (tab: 'code' | 'usb') => {
  fireEvent.click(await screen.findByTestId(`connect-phone-tab-${tab}`));
};
const settle = (ms = 30) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

beforeEach(() => {
  Object.assign(runner, {
    pairing: null,
    overview: { discovery: true, host: 'studio-pc', phones: [] },
    devices: [],
    problems: [],
    starts: 0,
  });
  startPairing.mockReset().mockImplementation(begin);
  cancelPairing.mockClear();
  onConnected.mockClear();
  onOpenChange.mockClear();
});
afterEach(cleanup);

/** Draws the code's path as pixels, as a camera would see it, and reads it. */
function readQr(svg: Element): string | undefined {
  const size = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
  const scale = 4;
  const width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y] of svg
    .querySelector('path')!
    .getAttribute('d')!
    .matchAll(/M(\d+) (\d+)/g)) {
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const at = ((Number(y) * scale + dy) * width + Number(x) * scale + dx) * 4;
        pixels.fill(0, at, at + 3);
      }
    }
  }
  return jsQR(pixels, width, width)?.data;
}

describe('QR code', () => {
  test('shows a code a camera reads, and the phone that scans it is connected', async () => {
    show();
    const code = await screen.findByTestId('connect-phone-qr');
    expect(readQr(code)).toBe(QR);

    become('pairing');
    expect(await screen.findByTestId('connect-phone-pairing')).toBeInTheDocument();
    become('connecting');
    expect(await screen.findByTestId('connect-phone-connecting')).toBeInTheDocument();
    become('connected', { serial: '192.168.1.5:41235', model: 'Pixel_8' });
    expect(await screen.findByTestId('connect-phone-connected')).toHaveTextContent('Pixel 8');
    await settle();
    expect(onConnected.mock.calls).toEqual([['192.168.1.5:41235']]);
    expect(startPairing).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('connect-phone-done'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('an expired code offers a new one', async () => {
    show();
    await screen.findByTestId('connect-phone-qr');
    become('expired');
    expect(await screen.findByTestId('connect-phone-expired')).toBeInTheDocument();
    expect(screen.queryByTestId('connect-phone-qr')).toBeNull();
    fireEvent.click(screen.getByTestId('connect-phone-new-code'));
    expect(await screen.findByTestId('connect-phone-qr')).toBeInTheDocument();
    expect(startPairing).toHaveBeenCalledTimes(2);
  });

  test('a runner that restarted forgot the code: it is not shown as good', async () => {
    show();
    await screen.findByTestId('connect-phone-qr');
    runner.pairing = null;
    expect(await screen.findByTestId('connect-phone-cancelled')).toBeInTheDocument();
  });

  test('leaving the tab cancels its code, and no other is made behind the next tab', async () => {
    show();
    await screen.findByTestId('connect-phone-qr');
    await openTab('code');
    await settle();
    expect(cancelPairing).toHaveBeenCalledWith('p1');
    expect(startPairing).toHaveBeenCalledTimes(1);
  });

  test('closing the dialog cancels the pairing', async () => {
    const { unmount } = show();
    await screen.findByTestId('connect-phone-qr');
    unmount();
    expect(cancelPairing).toHaveBeenCalledWith('p1');
  });

  test('closing it before the runner answered cancels the pairing when it does', async () => {
    let answer = (_started: PhonePairingStarted) => {};
    startPairing.mockImplementation(() =>
      ResultAsync.fromSafePromise(
        new Promise<PhonePairingStarted>((resolve) => {
          answer = resolve;
        }),
      ),
    );
    const { unmount } = show();
    await waitFor(() => expect(startPairing).toHaveBeenCalled());
    unmount();
    expect(cancelPairing).not.toHaveBeenCalled();
    answer({ pairing: { id: 'late', method: 'qr', state: 'waiting' }, qr: QR });
    await waitFor(() => expect(cancelPairing).toHaveBeenCalledWith('late'));
  });

  test('a phone that is not found shows the causes and names the computer', async () => {
    show(40);
    await screen.findByTestId('connect-phone-qr');
    expect(screen.queryByTestId('connect-phone-slow')).toBeNull();
    expect(await screen.findByTestId('connect-phone-slow')).toHaveTextContent('studio-pc');
    // The code is still good.
    expect(screen.getByTestId('connect-phone-qr')).toBeInTheDocument();
  });

  test('without discovery no code is made, and the typed address is offered', async () => {
    runner.overview.discovery = false;
    show();
    expect(await screen.findByTestId('connect-phone-no-discovery')).toHaveTextContent('studio-pc');
    expect(startPairing).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('connect-phone-use-code'));
    expect(await screen.findByTestId('connect-phone-address')).toBeInTheDocument();
  });

  test('a refused start says why and can be tried again', async () => {
    startPairing.mockImplementationOnce(() => errAsync(internal('adb is missing')));
    show();
    expect(await screen.findByTestId('connect-phone-start-failed')).toHaveTextContent(
      'adb is missing',
    );
    fireEvent.click(screen.getByTestId('connect-phone-retry'));
    expect(await screen.findByTestId('connect-phone-qr')).toBeInTheDocument();
  });
});

describe('pairing code', () => {
  const found = [
    { name: 'adb-ONE', address: '192.168.1.5:37123' },
    { name: 'adb-TWO', address: '192.168.1.6:37999' },
  ];

  test('a phone that was found asks only for the code', async () => {
    runner.overview.phones = found;
    show();
    await openTab('code');
    fireEvent.click(await screen.findByTestId('connect-phone-found-192.168.1.6:37999'));
    expect(screen.queryByTestId('connect-phone-address')).toBeNull();

    expect(screen.getByTestId('connect-phone-pair')).toBeDisabled();
    type('connect-phone-code-input', '12 34-56');
    fireEvent.click(screen.getByTestId('connect-phone-pair'));
    expect(startPairing).toHaveBeenLastCalledWith({
      method: 'code',
      address: '192.168.1.6:37999',
      code: '123456',
    });
  });

  test('a wrong code says so and lets the user type another', async () => {
    runner.overview.phones = found;
    show();
    await openTab('code');
    await screen.findByTestId('connect-phone-found');
    type('connect-phone-code-input', '111111');
    fireEvent.click(screen.getByTestId('connect-phone-pair'));
    await settle();
    become('failed', { failure: 'rejected' });
    expect(await screen.findByTestId('connect-phone-failed')).toBeInTheDocument();
    type('connect-phone-code-input', '222222');
    fireEvent.click(screen.getByTestId('connect-phone-pair'));
    await settle();
    become('connected', { serial: 's', model: 'Pixel_8' });
    expect(await screen.findByTestId('connect-phone-connected')).toBeInTheDocument();
  });

  test('a public address cannot be sent; a private one goes with where to connect', async () => {
    runner.overview.discovery = false;
    show();
    await openTab('code');
    await screen.findByTestId('connect-phone-address');
    type('connect-phone-code-input', '123456');
    type('connect-phone-address', '8.8.8.8:5555');
    fireEvent.blur(screen.getByTestId('connect-phone-address'));
    expect(screen.getByTestId('connect-phone-address-invalid')).toBeInTheDocument();
    expect(screen.getByTestId('connect-phone-pair')).toBeDisabled();

    type('connect-phone-address', '192.168.1.5:37123');
    type('connect-phone-connect-address', '192.168.1.5:41235');
    fireEvent.click(screen.getByTestId('connect-phone-pair'));
    expect(startPairing).toHaveBeenCalledWith({
      method: 'code',
      address: '192.168.1.5:37123',
      code: '123456',
      connectAddress: '192.168.1.5:41235',
    });
  });

  test('no phone found yet: it searches, explains, and lets the user type the address', async () => {
    show(20);
    await openTab('code');
    expect(await screen.findByTestId('connect-phone-searching')).toBeInTheDocument();
    expect(await screen.findByTestId('connect-phone-slow')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('connect-phone-type-address'));
    expect(screen.getByTestId('connect-phone-address')).toBeInTheDocument();
  });
});

describe('USB', () => {
  test('a phone that does not show up gets the likely causes, and is still looked for', async () => {
    show(40);
    await openTab('usb');
    expect(screen.queryByTestId('connect-phone-usb-slow')).toBeNull();
    expect(await screen.findByTestId('connect-phone-usb-slow')).toBeInTheDocument();
    expect(screen.getByTestId('connect-phone-usb-waiting')).toBeInTheDocument();
  });

  test('a device the computer cannot read says so at once, until another cable works', async () => {
    runner.overview.usbUnreadable = true;
    show();
    await openTab('usb');
    expect(await screen.findByTestId('connect-phone-usb-unreadable')).toBeInTheDocument();
    runner.overview = { ...runner.overview, usbUnreadable: false };
    await waitFor(() => expect(screen.queryByTestId('connect-phone-usb-unreadable')).toBeNull());
  });

  const phone = (serial: string, model: string) => ({
    serial,
    model,
    state: 'device',
    isEmulator: false,
  });

  test('a phone plugged in shows its problem, then that it is connected', async () => {
    runner.devices = [phone('OLD', 'Moto_G')];
    show();
    await openTab('usb');
    expect(await screen.findByTestId('connect-phone-usb-connected')).toHaveTextContent('Moto G');
    runner.problems = [{ serial: 'NEW', transport: 'usb', problem: 'unauthorized' }];
    expect(await screen.findByTestId('device-phone-problem-NEW')).toBeInTheDocument();
    expect(onConnected).not.toHaveBeenCalled();

    runner.problems = [];
    runner.devices = [phone('OLD', 'Moto_G'), phone('NEW', 'SM_S918B')];
    expect(await screen.findByTestId('connect-phone-connected')).toHaveTextContent('SM S918B');
    expect(onConnected).toHaveBeenCalledWith('NEW');
  });

  test('says that agents can use the phone', async () => {
    show();
    expect(await screen.findByTestId('connect-phone-agents-notice')).not.toBeEmptyDOMElement();
    await settle();
  });
});
