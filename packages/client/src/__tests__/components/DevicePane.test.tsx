import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { DeviceTouchOp } from '@funny/shared/device-touch';
import type { EmulatorControlBody, EmulatorState } from '@funny/shared/emulator-controls';
import { internal, type DomainError } from '@funny/shared/errors';
import type { StreamQuality } from '@funny/shared/stream-quality';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { ResultAsync, errAsync, okAsync } from 'neverthrow';

import type { DeviceScreenFrame, DeviceStatusDTO, DeviceStreamAnswer } from '@/lib/api/device';

import { renderWithProviders } from '../helpers/render';

const connectedEmulator = (): ResultAsync<DeviceStatusDTO, DomainError> =>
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
  });
const mockStatus = vi.fn(connectedEmulator);
/** An SDK with one AVD, and nothing running or plugged in. */
const NO_DEVICE: DeviceStatusDTO = {
  available: true,
  adbPath: '/sdk/platform-tools/adb',
  emulatorPath: '/sdk/emulator/emulator',
  devices: [],
  avds: ['Pixel_8_API_35'],
};
/**
 * Every status check of the test finds no device. An answer for the first check only
 * would let a later one, 15 s of real time after, find the default's emulator.
 */
const stayWithoutDevice = (extra: Partial<DeviceStatusDTO> = {}) =>
  mockStatus.mockImplementation(() => okAsync({ ...NO_DEVICE, ...extra }));
// A frame takes a moment, as a real capture does, so the stream loop yields.
const captureFrame = (): ResultAsync<DeviceScreenFrame, DomainError> =>
  ResultAsync.fromSafePromise(
    new Promise<DeviceScreenFrame>((resolve) =>
      setTimeout(
        () =>
          resolve({
            blob: new Blob(['frame'], { type: 'image/jpeg' }),
            deviceWidth: 1080,
            deviceHeight: 2400,
          }),
        20,
      ),
    ),
  );
const mockScreenFrame = vi.fn(captureFrame);
const mockStart = vi.fn(() => okAsync({ ok: true, pid: 1234 }));
const mockStop = vi.fn(() => okAsync({ ok: true }));
const mockInput = vi.fn(() => okAsync({ ok: true }));
const mockTouch = vi.fn((_serial: string, _ops: DeviceTouchOp[]) => okAsync({ ok: true }));
const EMULATOR_STATE: EmulatorState = {
  network: 'full',
  snapshots: [{ name: 'before-login', savedAt: '2026-12-21 03:35:37' }],
};
const mockEmulatorState = vi.fn((): ResultAsync<EmulatorState, DomainError> =>
  okAsync(EMULATOR_STATE),
);
const mockEmulatorControl = vi.fn(
  (_body: EmulatorControlBody): ResultAsync<EmulatorState, DomainError> => okAsync(EMULATOR_STATE),
);
const mockLogs = vi.fn(() => okAsync({ logs: '12-20 23:00:00 E MyApp: test error' }));

const mockStream = vi.fn(
  (
    _action: 'start' | 'stop',
    _serial: string,
    _options?: { quality?: StreamQuality; fresh?: boolean },
  ): ResultAsync<DeviceStreamAnswer, DomainError> =>
    okAsync({ state: 'live', width: 720, height: 1600, deviceWidth: 1080, deviceHeight: 2400 }),
);

mock.module('@/lib/api/device', () => ({
  deviceApi: {
    status: mockStatus,
    start: mockStart,
    stop: mockStop,
    release: vi.fn(),
    leaveLine: vi.fn(),
    input: mockInput,
    touch: mockTouch,
    emulatorState: mockEmulatorState,
    emulatorControl: mockEmulatorControl,
    logs: mockLogs,
    screenFrame: mockScreenFrame,
    stream: mockStream,
    pairing: () => okAsync({ pairing: null, discovery: false, host: 'studio-pc', phones: [] }),
    cancelPairing: vi.fn(),
    startPairing: vi.fn(),
  },
}));

const { DevicePane } = await import('@/components/DevicePane');
const { DockPanelVisibleContext } = await import('@/components/dockview/panel-visibility');
const { applyDeviceStreamState, pushDeviceStreamFrame } =
  await import('@/lib/realtime/device-stream');
const { useStreamQualityStore } = await import('@/stores/stream-quality-store');
const { useDeviceReservationsStore } = await import('@/stores/device-reservations-store');
const { useEmulatorStartStore } = await import('@/stores/emulator-start-store');
const { useDeviceUsageStore } = await import('@/stores/device-usage-store');

/** Opens a menu or popover and lets it render. */
const openMenu = (testId: string) =>
  act(async () => {
    fireEvent.click(screen.getByTestId(testId));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** An Annex B keyframe (a sequence parameter set) and a delta frame, as the runner sends them. */
const KEYFRAME = btoa(String.fromCharCode(0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x2a, 0xaa));
const DELTA = btoa(String.fromCharCode(0, 0, 0, 1, 0x41, 0x9a));
const videoFrame = (seq: number, key: boolean, serial = 'emulator-5554') => ({
  serial,
  seq,
  width: 720,
  height: 1600,
  at: seq,
  key,
  data: key ? KEYFRAME : DELTA,
});

interface FakeVideoFrame {
  displayWidth: number;
  displayHeight: number;
  close(): void;
}

/** A browser that decodes video: every decoded chunk comes out as a 720×1600 frame. */
function installVideoDecoder(): () => void {
  const scope = globalThis as Record<string, unknown>;
  const before = { decoder: scope.VideoDecoder, chunk: scope.EncodedVideoChunk };
  scope.EncodedVideoChunk = class {
    constructor(readonly init: { type: string }) {}
  };
  scope.VideoDecoder = class {
    state = 'unconfigured';
    decodeQueueSize = 0;
    constructor(private readonly init: { output: (frame: FakeVideoFrame) => void }) {}
    configure() {
      this.state = 'configured';
    }
    decode() {
      this.init.output({ displayWidth: 720, displayHeight: 1600, close() {} });
    }
    close() {
      this.state = 'closed';
    }
  };
  return () => {
    scope.VideoDecoder = before.decoder;
    scope.EncodedVideoChunk = before.chunk;
  };
}

afterEach(() => {
  cleanup();
  // Reset, not clear: also drops a one-time answer the test did not use.
  mockStatus.mockReset();
  mockStatus.mockImplementation(connectedEmulator);
  mockStart.mockClear();
  mockStop.mockClear();
  mockInput.mockClear();
  mockTouch.mockClear();
  mockEmulatorState.mockClear();
  mockEmulatorControl.mockClear();
  mockLogs.mockClear();
  mockScreenFrame.mockClear();
  mockScreenFrame.mockImplementation(captureFrame);
  mockStream.mockClear();
  useStreamQualityStore.setState({ quality: { browser: 'auto', desktop: 'auto', device: 'auto' } });
  useEmulatorStartStore.setState({ headless: false, saveState: false });
  localStorage.removeItem('device_panel_emulator_start');
});

describe('DevicePane', () => {
  test('renders live screen, hardware buttons, and toggles logcat for a connected emulator', async () => {
    renderWithProviders(<DevicePane />);

    const img = await screen.findByTestId('device-screen-img');
    await waitFor(() => expect(img.getAttribute('src')).toStartWith('blob:'));
    expect(mockScreenFrame).toHaveBeenCalledWith('emulator-5554', 'auto', expect.anything());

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

  test('a stopped emulator leaves the panel at once, never as a broken picture', async () => {
    renderWithProviders(<DevicePane />);
    const img = await screen.findByTestId('device-screen-img');
    await waitFor(() => expect(img.getAttribute('src')).toStartWith('blob:'));

    // Shutting down: adb still lists it, and its screen no longer answers.
    mockScreenFrame.mockImplementation(() => errAsync(internal('device offline')));
    fireEvent.click(screen.getByTestId('device-stop-btn'));

    expect(await screen.findByTestId('device-avd-list')).toBeInTheDocument();
    expect(screen.queryByTestId('device-screen-img')).toBeNull();
  });

  test('no picture yet shows a waiting state, not an image without a source', async () => {
    mockScreenFrame.mockImplementation(() => errAsync(internal('no frame')));
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-screen-waiting')).toBeInTheDocument();
    expect(screen.queryByTestId('device-screen-img')).toBeNull();
  });

  /** The touch operations sent so far, in order, across requests. */
  const sentOps = () => mockTouch.mock.calls.flatMap(([, ops]) => ops);

  /** The picture, loaded and shown at 360×800 (the device is 1080×2400). */
  async function shownPicture() {
    renderWithProviders(<DevicePane />);
    const img = await screen.findByTestId('device-screen-img');
    await waitFor(() => expect(img.getAttribute('src')).toStartWith('blob:'));
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 360, height: 800 }) as DOMRect;
    return img;
  }

  test('a tap on the scaled-down picture lands on the device pixel under it', async () => {
    const img = await shownPicture();

    fireEvent.pointerDown(img, { clientX: 180, clientY: 400 });
    fireEvent.pointerUp(img, { clientX: 180, clientY: 400 });
    await waitFor(() =>
      expect(sentOps()).toEqual([{ kind: 'down', points: [{ x: 540, y: 1200 }] }, { kind: 'up' }]),
    );
    expect(mockTouch.mock.calls[0][0]).toBe('emulator-5554');
  });

  test('a drag moves the finger while the button is held, not after it is let go', async () => {
    const img = await shownPicture();

    fireEvent.pointerDown(img, { clientX: 180, clientY: 700 });
    fireEvent.pointerMove(img, { clientX: 180, clientY: 500 });
    fireEvent.pointerMove(img, { clientX: 200, clientY: 300 });
    // Still held: the finger is already where the mouse went.
    await waitFor(() =>
      expect(sentOps().at(-1)).toEqual({ kind: 'move', points: [{ x: 600, y: 900 }] }),
    );
    expect(sentOps().some((op) => op.kind === 'up')).toBe(false);

    fireEvent.pointerUp(img, { clientX: 200, clientY: 300 });
    await waitFor(() => expect(sentOps().at(-1)).toEqual({ kind: 'up' }));
    expect(sentOps()[0]).toEqual({ kind: 'down', points: [{ x: 540, y: 2100 }] });
  });

  test('Ctrl + drag pinches: a second finger mirrored through the screen’s center', async () => {
    const img = await shownPicture();

    fireEvent.pointerDown(img, { clientX: 90, clientY: 200, ctrlKey: true });
    await waitFor(() =>
      expect(sentOps()[0]).toEqual({
        kind: 'down',
        points: [
          { x: 270, y: 600 },
          { x: 810, y: 1800 },
        ],
      }),
    );
    expect(screen.getAllByTestId('device-finger-mark')).toHaveLength(2);

    fireEvent.pointerMove(img, { clientX: 0, clientY: 0, ctrlKey: true });
    fireEvent.pointerUp(img, { clientX: 0, clientY: 0 });
    await waitFor(() => expect(sentOps().at(-1)).toEqual({ kind: 'up' }));
    expect(sentOps()).toContainEqual({
      kind: 'move',
      points: [
        { x: 0, y: 0 },
        { x: 1080, y: 2400 },
      ],
    });
    expect(screen.queryByTestId('device-finger-mark')).toBeNull();
  });

  test('the wheel scrolls what is under the pointer, a notch at a time', async () => {
    const img = await shownPicture();

    fireEvent.wheel(img, { clientX: 180, clientY: 400, deltaY: 100 });
    // Less than a notch waits for more.
    fireEvent.wheel(img, { clientX: 180, clientY: 400, deltaY: 40 });
    await waitFor(() =>
      expect(sentOps()).toEqual([{ kind: 'scroll', x: 540, y: 1200, dx: 0, dy: 1 }]),
    );
  });

  describe('in a browser that decodes video', () => {
    let restore: () => void;
    beforeEach(() => {
      restore = installVideoDecoder();
    });
    afterEach(() => restore());

    test('shows the device’s video in place of captures, and stops it when the panel closes', async () => {
      const { unmount } = renderWithProviders(<DevicePane />);
      await waitFor(() =>
        expect(mockStream).toHaveBeenCalledWith('start', 'emulator-5554', {
          quality: 'auto',
          fresh: true,
        }),
      );
      // Captures until the video's first frame.
      expect(await screen.findByTestId('device-screen-img')).toBeInTheDocument();

      pushDeviceStreamFrame(videoFrame(1, true));
      expect(await screen.findByTestId('device-screen-video')).toBeInTheDocument();
      expect(screen.queryByTestId('device-screen-img')).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 60));
      const captures = mockScreenFrame.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(mockScreenFrame.mock.calls.length).toBe(captures);

      unmount();
      expect(mockStream).toHaveBeenCalledWith('stop', 'emulator-5554');
    });

    test('another quality is asked of the runner at once, without stopping the video', async () => {
      renderWithProviders(<DevicePane />);
      await waitFor(() => expect(mockStream).toHaveBeenCalledTimes(1));
      pushDeviceStreamFrame(videoFrame(1, true));
      await screen.findByTestId('device-screen-video');

      fireEvent.click(screen.getByTestId('device-stream-quality-menu'));
      fireEvent.click(await screen.findByTestId('device-stream-quality-high'));
      await waitFor(() =>
        expect(mockStream).toHaveBeenLastCalledWith('start', 'emulator-5554', {
          quality: 'high',
          fresh: false,
        }),
      );
      expect(mockStream.mock.calls.some(([action]) => action === 'stop')).toBe(false);
      expect(screen.getByTestId('device-screen-video')).toBeInTheDocument();
    });

    test('a tap on the video lands on the device pixel under it', async () => {
      renderWithProviders(<DevicePane />);
      await waitFor(() => expect(mockStream).toHaveBeenCalled());
      pushDeviceStreamFrame(videoFrame(1, true));
      const video = await screen.findByTestId('device-screen-video');
      // The video is 720×1600, shown at 360×800; the device is 1080×2400.
      video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 360, height: 800 }) as DOMRect;

      fireEvent.pointerDown(video, { clientX: 90, clientY: 200 });
      fireEvent.pointerUp(video, { clientX: 90, clientY: 200 });
      await waitFor(() =>
        expect(mockTouch.mock.calls.flatMap(([, ops]) => ops)).toEqual([
          { kind: 'down', points: [{ x: 270, y: 600 }] },
          { kind: 'up' },
        ]),
      );
    });

    test('a frame that cannot be decoded without a keyframe asks the runner for one', async () => {
      renderWithProviders(<DevicePane />);
      await waitFor(() => expect(mockStream).toHaveBeenCalledTimes(1));
      // The first request was long enough ago for another to be worth it.
      const realNow = Date.now;
      Date.now = () => realNow() + 5_000;
      try {
        pushDeviceStreamFrame(videoFrame(7, false));
        pushDeviceStreamFrame(videoFrame(8, false));
      } finally {
        Date.now = realNow;
      }
      // One request for the two frames, and nothing is shown from them.
      expect(mockStream.mock.calls.filter(([action]) => action === 'start')).toHaveLength(2);
      expect(mockStream.mock.calls[1]).toEqual([
        'start',
        'emulator-5554',
        { quality: 'auto', fresh: true },
      ]);
      expect(screen.queryByTestId('device-screen-video')).toBeNull();
    });

    test('frames of another device are ignored', async () => {
      renderWithProviders(<DevicePane />);
      await waitFor(() => expect(mockStream).toHaveBeenCalled());
      pushDeviceStreamFrame(videoFrame(1, true, 'emulator-5556'));
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(screen.queryByTestId('device-screen-video')).toBeNull();
    });

    test('a device that cannot send video stays on captures', async () => {
      renderWithProviders(<DevicePane />);
      await waitFor(() => expect(mockStream).toHaveBeenCalled());
      pushDeviceStreamFrame(videoFrame(1, true));
      await screen.findByTestId('device-screen-video');

      applyDeviceStreamState({ serial: 'emulator-5554', state: 'unavailable', at: 1 });
      const img = await screen.findByTestId('device-screen-img');
      await waitFor(() => expect(img.getAttribute('src')).toStartWith('blob:'));
      expect(screen.queryByTestId('device-screen-video')).toBeNull();
    });
  });

  test('the quality chosen in the toolbar is the one captures are asked at', async () => {
    renderWithProviders(<DevicePane />);
    const img = await screen.findByTestId('device-screen-img');
    await waitFor(() => expect(img.getAttribute('src')).toStartWith('blob:'));

    fireEvent.click(screen.getByTestId('device-stream-quality-menu'));
    fireEvent.click(await screen.findByTestId('device-stream-quality-saver'));
    await waitFor(() =>
      expect(mockScreenFrame).toHaveBeenLastCalledWith('emulator-5554', 'saver', expect.anything()),
    );
    expect(localStorage.getItem('device_panel_stream_quality')).toBe('saver');
  });

  test('the toolbar buttons have tooltips', async () => {
    // Hover after the first frame: a tooltip opening as the picture arrives hangs happy-dom.
    await shownPicture();
    fireEvent.mouseEnter(await screen.findByTestId('device-live-toggle'));
    fireEvent.pointerEnter(screen.getByTestId('device-live-toggle'));
    expect(await screen.findByText('Pause the live screen')).toBeInTheDocument();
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

  describe('looking for devices', () => {
    const noDevice = (): ResultAsync<DeviceStatusDTO, DomainError> => okAsync(NO_DEVICE);
    /** The status checks scheduled now, by their period. */
    const intervals = new Map<number, { tick: () => void; ms: number }>();
    const real = { set: globalThis.setInterval, clear: globalThis.clearInterval };
    const checks = () => [...intervals.values()].filter(({ ms }) => ms === 3_000 || ms === 15_000);

    beforeEach(() => {
      intervals.clear();
      let id = 1_000_000;
      Object.assign(globalThis, {
        setInterval: (tick: () => void, ms: number) => {
          intervals.set(++id, { tick, ms });
          return id;
        },
        clearInterval: (timer: number) => {
          if (!intervals.delete(timer)) real.clear(timer);
        },
      });
    });
    afterEach(() => {
      Object.assign(globalThis, { setInterval: real.set, clearInterval: real.clear });
    });

    test('a device that comes online after the panel opened appears without a refresh', async () => {
      mockStatus.mockImplementationOnce(noDevice);
      renderWithProviders(<DevicePane />);
      expect(await screen.findByTestId('device-avd-list')).toBeInTheDocument();
      // No device: it looks seldom.
      expect(checks().map(({ ms }) => ms)).toEqual([15_000]);

      // The next check (the default mock) finds the booted emulator.
      await act(async () => checks()[0].tick());
      expect(await screen.findByTestId('device-screen-img')).toBeInTheDocument();
      await waitFor(() => expect(checks().map(({ ms }) => ms)).toEqual([3_000]));
    });

    test('no device left takes the phone mark off the threads that used one', async () => {
      useDeviceUsageStore.setState({ usedBy: { 't-1': true } });
      renderWithProviders(<DevicePane />);
      await screen.findByTestId('device-screen-img');
      expect(useDeviceUsageStore.getState().usedBy).toEqual({ 't-1': true });

      mockStatus.mockImplementationOnce(noDevice);
      await act(async () => checks()[0].tick());
      expect(useDeviceUsageStore.getState().usedBy).toEqual({});
    });

    test('a started emulator is looked for often until adb lists it', async () => {
      mockStatus.mockImplementationOnce(noDevice).mockImplementationOnce(noDevice);
      renderWithProviders(<DevicePane />);
      fireEvent.click(await screen.findByTestId('device-start-avd-Pixel_8_API_35'));
      await waitFor(() => expect(checks().map(({ ms }) => ms)).toEqual([3_000]));
    });

    test('the AVD list and its open menu outlast a later check that finds no device', async () => {
      stayWithoutDevice({ coldBootAvds: ['Pixel_8_API_35'] });
      renderWithProviders(<DevicePane />);
      await screen.findByTestId('device-start-avd-Pixel_8_API_35');
      await openMenu('device-avd-menu-Pixel_8_API_35');
      expect(checks().map(({ ms }) => ms)).toEqual([15_000]);

      await act(async () => checks()[0].tick());
      expect(screen.getByTestId('device-start-avd-Pixel_8_API_35')).toBeInTheDocument();
      expect(screen.getByTestId('device-avd-wipe-Pixel_8_API_35')).toBeInTheDocument();
      expect(screen.getByTestId('device-avd-always-cold-Pixel_8_API_35')).toBeInTheDocument();
      expect(mockStatus).toHaveBeenCalledTimes(2);
    });

    test('a panel behind another tab asks for nothing until it is shown', async () => {
      const pane = (shown: boolean) => (
        <DockPanelVisibleContext.Provider value={shown}>
          <DevicePane />
        </DockPanelVisibleContext.Provider>
      );
      const { rerender } = renderWithProviders(pane(false));
      await act(async () => {});
      expect(mockStatus).not.toHaveBeenCalled();
      expect(checks()).toEqual([]);

      rerender(pane(true));
      expect(await screen.findByTestId('device-screen-img')).toBeInTheDocument();
      expect(checks()).toHaveLength(1);

      rerender(pane(false));
      expect(checks()).toEqual([]);
    });
  });

  test('lists available AVDs with Start buttons when no device is online', async () => {
    stayWithoutDevice();

    renderWithProviders(<DevicePane />);

    const startBtn = await screen.findByTestId('device-start-avd-Pixel_8_API_35');
    fireEvent.click(startBtn);
    await waitFor(() =>
      expect(mockStart).toHaveBeenCalledWith('Pixel_8_API_35', { saveState: false }),
    );
  });

  test('the menu beside Start keeps how emulators start and offers cold boot and wipe', async () => {
    stayWithoutDevice();
    renderWithProviders(<DevicePane />);
    await screen.findByTestId('device-start-avd-Pixel_8_API_35');

    await openMenu('device-avd-menu-Pixel_8_API_35');
    fireEvent.click(screen.getByTestId('device-avd-option-save-state'));
    // Ticking an option leaves the menu open: another click on its button would close it.
    fireEvent.click(screen.getByTestId('device-avd-option-headless'));
    expect(JSON.parse(localStorage.getItem('device_panel_emulator_start') ?? '{}')).toEqual({
      headless: true,
      saveState: true,
    });

    fireEvent.click(screen.getByTestId('device-start-avd-Pixel_8_API_35'));
    await waitFor(() =>
      expect(mockStart).toHaveBeenLastCalledWith('Pixel_8_API_35', {
        headless: true,
        saveState: true,
      }),
    );
  });

  test('cold boot starts at once; wipe data asks first', async () => {
    stayWithoutDevice();
    renderWithProviders(<DevicePane />);
    await screen.findByTestId('device-start-avd-Pixel_8_API_35');

    await openMenu('device-avd-menu-Pixel_8_API_35');
    fireEvent.click(screen.getByTestId('device-avd-cold-boot-Pixel_8_API_35'));
    await waitFor(() =>
      expect(mockStart).toHaveBeenLastCalledWith('Pixel_8_API_35', {
        saveState: false,
        coldBoot: true,
      }),
    );
  });

  test('an AVD that always starts cold offers no "save state" and says how to change it', async () => {
    stayWithoutDevice({ coldBootAvds: ['Pixel_8_API_35'] });
    useEmulatorStartStore.setState({ saveState: true });
    renderWithProviders(<DevicePane />);
    await screen.findByTestId('device-start-avd-Pixel_8_API_35');

    await openMenu('device-avd-menu-Pixel_8_API_35');
    const saveState = screen.getByTestId('device-avd-option-save-state');
    expect(saveState).toHaveAttribute('aria-checked', 'false');
    expect(saveState).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('device-avd-always-cold-Pixel_8_API_35')).toHaveTextContent(
      'Quick boot',
    );
    // It always boots cold: there is no separate cold boot to offer.
    expect(screen.queryByTestId('device-avd-cold-boot-Pixel_8_API_35')).toBeNull();
  });

  test('wiping an AVD’s data needs a confirmation', async () => {
    stayWithoutDevice();
    renderWithProviders(<DevicePane />);
    await screen.findByTestId('device-start-avd-Pixel_8_API_35');

    await openMenu('device-avd-menu-Pixel_8_API_35');
    fireEvent.click(screen.getByTestId('device-avd-wipe-Pixel_8_API_35'));
    expect(await screen.findByTestId('device-avd-wipe-dialog')).toBeInTheDocument();
    expect(mockStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('device-avd-wipe-confirm'));
    await waitFor(() =>
      expect(mockStart).toHaveBeenCalledWith('Pixel_8_API_35', {
        saveState: false,
        wipeData: true,
      }),
    );
  });

  test('a running emulator rotates, slows its network and goes back to a snapshot', async () => {
    renderWithProviders(<DevicePane />);
    await waitFor(() => expect(mockEmulatorState).toHaveBeenCalled());
    const serial = 'emulator-5554';

    await waitFor(() => expect(screen.getByTestId('device-emulator-rotate')).toBeEnabled());
    fireEvent.click(screen.getByTestId('device-emulator-rotate'));
    await waitFor(() =>
      expect(mockEmulatorControl).toHaveBeenLastCalledWith({ serial, action: 'rotate' }),
    );

    await waitFor(() => expect(screen.getByTestId('device-emulator-network')).toBeEnabled());
    await openMenu('device-emulator-network');
    fireEvent.click(screen.getByTestId('device-network-gprs'));
    await waitFor(() =>
      expect(mockEmulatorControl).toHaveBeenLastCalledWith({
        serial,
        action: 'network',
        profile: 'gprs',
      }),
    );

    await openMenu('device-emulator-snapshots');
    fireEvent.click(await screen.findByTestId('device-snapshot-load-before-login'));
    await waitFor(() =>
      expect(mockEmulatorControl).toHaveBeenLastCalledWith({
        serial,
        action: 'snapshot-load',
        name: 'before-login',
      }),
    );
    await waitFor(() => expect(screen.getByTestId('device-snapshot-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('device-snapshot-save'));
    await waitFor(() =>
      expect(mockEmulatorControl).toHaveBeenLastCalledWith(
        expect.objectContaining({ serial, action: 'snapshot-save' }),
      ),
    );
    const saved = mockEmulatorControl.mock.lastCall?.[0];
    expect(saved?.action === 'snapshot-save' && saved.name).toMatch(/^funny-\d{8}-\d{6}$/);
  });

  test('a reservation that changed is shown at once, not at the next poll', async () => {
    stayWithoutDevice();
    renderWithProviders(<DevicePane />);
    await screen.findByTestId('device-avd-list');
    expect(screen.queryByTestId('device-reservations')).toBeNull();
    stayWithoutDevice({
      reservations: {
        limit: 1,
        running: 1,
        leases: [],
        line: [{ threadId: 't1', title: 'Check the ads', avd: 'Pixel_8_API_35', since: 0 }],
      },
    });
    act(() => useDeviceReservationsStore.getState().noteChange());
    expect(await screen.findByTestId('device-line-t1')).toBeInTheDocument();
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

  test('a runner that can connect a phone offers it from the toolbar and with no device', async () => {
    stayWithoutDevice({ phoneConnect: true });
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-empty-connect-phone')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('device-connect-phone'));
    expect(await screen.findByTestId('connect-phone-dialog')).toBeInTheDocument();
    expect(await screen.findByTestId('connect-phone-no-discovery')).toBeInTheDocument();
  });

  test('an AVD-less runner offers it in the empty state too', async () => {
    stayWithoutDevice({ phoneConnect: true, avds: [] });
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-pane-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('device-empty-connect-phone'));
    expect(await screen.findByTestId('connect-phone-dialog')).toBeInTheDocument();
    expect(await screen.findByTestId('connect-phone-no-discovery')).toBeInTheDocument();
  });

  test('it is offered while another device is shown', async () => {
    mockStatus.mockImplementation(() =>
      connectedEmulator().map((status) => ({ ...status, phoneConnect: true })),
    );
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-screen-container')).toBeInTheDocument();
    expect(screen.getByTestId('device-connect-phone')).toBeInTheDocument();
  });

  test.each([
    ['an older runner', {}],
    ['a sandbox', { phoneConnect: false }],
  ])('%s does not offer it', async (_who, extra) => {
    stayWithoutDevice(extra);
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-avd-list')).toBeInTheDocument();
    expect(screen.queryByTestId('device-connect-phone')).toBeNull();
    expect(screen.queryByTestId('device-empty-connect-phone')).toBeNull();
    expect(screen.queryByTestId('device-phone-problems')).toBeNull();
  });

  test('a phone that was connected and is away is offered back', async () => {
    const phone = { id: 'HW1', model: 'Pixel_8', lastConnectedAt: 1, connected: false };
    stayWithoutDevice({ phoneConnect: true, phones: [phone] });
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-known-phone-HW1')).toHaveTextContent('Pixel 8');
  });

  test('a phone that cannot be used is listed with its problem, beside the device shown', async () => {
    mockStatus.mockImplementation(() =>
      connectedEmulator().map((status) => ({
        ...status,
        phoneProblems: [{ serial: 'R58M1', transport: 'usb', problem: 'unauthorized' }],
      })),
    );
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-phone-problem-R58M1')).toBeInTheDocument();
    expect(screen.getByTestId('device-screen-container')).toBeInTheDocument();
  });
});

describe('zoom on a phone', () => {
  test('plays one pinch at a time', async () => {
    mockStatus.mockImplementation(() =>
      okAsync({ ...NO_DEVICE, devices: [{ serial: 'R1', state: 'device', isEmulator: false }] }),
    );
    let played = () => {};
    mockInput.mockImplementationOnce(() =>
      ResultAsync.fromSafePromise(
        new Promise<{ ok: boolean }>((resolve) => {
          played = () => resolve({ ok: true });
        }),
      ),
    );
    renderWithProviders(<DevicePane />);
    fireEvent.click(await screen.findByTestId('device-zoom-in'));
    expect(mockInput).toHaveBeenLastCalledWith({ serial: 'R1', action: 'pinch', scale: 1.6 });
    expect(screen.getByTestId('device-zoom-out')).toBeDisabled();
    await act(async () => played());
    fireEvent.click(screen.getByTestId('device-zoom-out'));
    expect(mockInput).toHaveBeenLastCalledWith({ serial: 'R1', action: 'pinch', scale: 0.625 });
    await waitFor(() => expect(screen.getByTestId('device-zoom-in')).toBeEnabled());
  });

  test('an emulator does not offer it: Ctrl+drag pinches there', async () => {
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-stop-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('device-zoom-in')).toBeNull();
  });
});

describe('iOS devices of a Mac runner', () => {
  const SIMULATOR = 'AAAAAAAA-0000-4000-8000-000000000001';
  const LABEL = 'iPhone 17 Pro (iOS 26.1)';

  test('a simulator that is off starts from the launcher, without an emulator menu', async () => {
    stayWithoutDevice({
      adbPath: null,
      avds: [],
      simulators: [{ udid: SIMULATOR, label: LABEL, state: 'shutdown' }],
    });
    renderWithProviders(<DevicePane />);
    const start = await screen.findByTestId(`device-start-avd-${LABEL}`);
    expect(screen.queryByTestId(`device-avd-menu-${LABEL}`)).toBeNull();
    fireEvent.click(start);
    await waitFor(() => expect(mockStart).toHaveBeenCalledWith(LABEL, expect.anything()));
  });

  const showing = (serial: string, isEmulator: boolean) =>
    stayWithoutDevice({ devices: [{ serial, state: 'device', model: LABEL, isEmulator }] });

  test('a simulator has the buttons of iOS and none of the Android controls', async () => {
    showing(SIMULATOR, true);
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-key-home')).toBeTruthy();
    expect(screen.getByTestId('device-key-recents')).toBeTruthy();
    for (const id of ['device-key-back', 'device-key-power', 'device-emulator-rotate']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.getByTestId('device-stop-btn')).toBeTruthy();
    expect(screen.getByTestId('device-logcat-toggle')).toBeTruthy();
  });

  test('an iPhone cannot be stopped, and offers no log', async () => {
    showing('00008130-001A2B3C4D5E6F70', false);
    renderWithProviders(<DevicePane />);
    expect(await screen.findByTestId('device-key-home')).toBeTruthy();
    expect(screen.queryByTestId('device-stop-btn')).toBeNull();
    expect(screen.queryByTestId('device-logcat-toggle')).toBeNull();
    expect(screen.queryByTestId('device-zoom-in')).toBeNull();
  });
});

describe('screen capture retry backoff', () => {
  test('backs off failing captures up to 10 s and resets after a successful frame', async () => {
    vi.useFakeTimers();
    try {
      let succeedOnce = false;
      mockScreenFrame.mockImplementation(() => {
        if (succeedOnce) {
          succeedOnce = false;
          return okAsync({
            blob: new Blob(['frame'], { type: 'image/jpeg' }),
            deviceWidth: 1080,
            deviceHeight: 2400,
          });
        }
        return errAsync(internal('adb screencap failed'));
      });

      renderWithProviders(<DevicePane />);
      // Flush initial status + first screenFrame failure.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockScreenFrame).toHaveBeenCalledTimes(1);

      const advance = async (ms: number) => {
        await act(async () => {
          vi.advanceTimersByTime(ms);
          await Promise.resolve();
          await Promise.resolve();
        });
      };

      // 1st retry at 750 ms
      await advance(749);
      expect(mockScreenFrame).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(mockScreenFrame).toHaveBeenCalledTimes(2);

      // 2nd retry at 1500 ms
      await advance(1499);
      expect(mockScreenFrame).toHaveBeenCalledTimes(2);
      await advance(1);
      expect(mockScreenFrame).toHaveBeenCalledTimes(3);

      // 3rd retry at 3000 ms, 4th at 6000 ms, 5th capped at 10000 ms
      await advance(3000);
      expect(mockScreenFrame).toHaveBeenCalledTimes(4);
      await advance(6000);
      expect(mockScreenFrame).toHaveBeenCalledTimes(5);
      await advance(9999);
      expect(mockScreenFrame).toHaveBeenCalledTimes(5);
      // Let the 6th call succeed, which immediately triggers the 7th (which fails)
      // and resets backoff back to 750 ms.
      succeedOnce = true;
      await advance(1);
      expect(mockScreenFrame).toHaveBeenCalledTimes(7);

      // Backoff reset to 750 ms after the successful frame
      await advance(749);
      expect(mockScreenFrame).toHaveBeenCalledTimes(7);
      await advance(1);
      expect(mockScreenFrame).toHaveBeenCalledTimes(8);
    } finally {
      vi.useRealTimers();
    }
  });
});
