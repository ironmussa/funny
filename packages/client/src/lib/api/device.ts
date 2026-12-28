import type { DeviceStreamState, StreamQuality } from '@funny/shared';
import type { DeviceReservations } from '@funny/shared/device-reservations';
import type { DeviceTouchOp } from '@funny/shared/device-touch';
import type {
  EmulatorControlBody,
  EmulatorStartOptions,
  EmulatorState,
} from '@funny/shared/emulator-controls';
import type { DomainError } from '@funny/shared/errors';
import type { IosSimulator } from '@funny/shared/ios-device';
import type {
  KnownPhone,
  PhoneHelperState,
  PhonePairingOverview,
  PhonePairingStart,
  PhonePairingStarted,
  PhoneProblem,
  PhoneReconnectAnswer,
  PhoneRequestView,
} from '@funny/shared/phone-connect';
import { ResultAsync } from 'neverthrow';

import { request, requestForThread, urlInThread } from './_core';

/** One frame of the device's screen, with the device's own size for mapping taps. */
export interface DeviceScreenFrame {
  blob: Blob;
  /** Device pixels, which may be more than the picture's (it is scaled down). */
  deviceWidth: number;
  deviceHeight: number;
}

async function fetchScreenFrame(url: string, signal?: AbortSignal): Promise<DeviceScreenFrame> {
  const res = await fetch(url, { credentials: 'include', signal });
  if (!res.ok) throw new Error(`Screen capture failed (${res.status})`);
  const deviceWidth = Number(res.headers.get('X-Device-Width')) || 0;
  const deviceHeight = Number(res.headers.get('X-Device-Height')) || 0;
  return { blob: await res.blob(), deviceWidth, deviceHeight };
}

export interface ConnectedDeviceDTO {
  /** An adb serial, or the UDID of an iOS device (`isIosDevice`). */
  serial: string;
  state: string;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
  /** A phone's own serial, the `id` of a known phone. */
  hardwareId?: string;
  isEmulator: boolean;
}

export interface DeviceStatusDTO {
  available: boolean;
  adbPath: string | null;
  emulatorPath: string | null;
  devices: ConnectedDeviceDTO[];
  avds: string[];
  /** The iOS simulators of a Mac with Xcode, running or not; absent from an older runner. */
  simulators?: IosSimulator[];
  /** AVDs whose own configuration always starts them cold: they cannot save their state. */
  coldBootAvds?: string[];
  /** Which threads hold and wait for devices; null in a sandbox, absent from an older runner. */
  reservations?: DeviceReservations | null;
  /** Phones adb sees and cannot use, with why; absent from an older runner. */
  phoneProblems?: PhoneProblem[];
  /** The runner can connect a phone; absent from an older runner, false in a sandbox. */
  phoneConnect?: boolean;
  /** The phones that were connected, also the ones that are away; absent from an older runner. */
  phones?: KnownPhone[];
}

interface DeviceInputBody {
  serial: string;
  action: 'tap' | 'long_press' | 'swipe' | 'type' | 'key' | 'pinch';
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  durationMs?: number;
  /** For pinch: above 1 zooms in. */
  scale?: number;
  key?: string;
  text?: string;
}

/** The live video's state after a start, with the sizes the panel maps taps with. */
export interface DeviceStreamAnswer {
  state: DeviceStreamState;
  reason?: string;
  width?: number;
  height?: number;
  /** The device screen's size in its own pixels. */
  deviceWidth?: number;
  deviceHeight?: number;
}

/** A call with a `threadId` goes to the runner of that thread's project, for a card in the thread. */
export const deviceApi = {
  status: (signal?: AbortSignal, threadId?: string) =>
    requestForThread<DeviceStatusDTO>(threadId, '/device/status', { signal }),
  start: (avd: string, options?: EmulatorStartOptions) =>
    request<{ ok: boolean; pid: number | null }>('/device/start', {
      method: 'POST',
      body: JSON.stringify({ avd, ...options }),
    }),
  stop: (serial: string) =>
    request<{ ok: boolean }>('/device/stop', {
      method: 'POST',
      body: JSON.stringify({ serial }),
    }),
  /** Take a device back from the thread that reserved it. */
  release: (serial: string) =>
    request<{ ok: boolean }>('/device/release', {
      method: 'POST',
      body: JSON.stringify({ serial }),
    }),
  /** Take a thread out of the line for an emulator; its agent is told. */
  leaveLine: (threadId: string) =>
    request<{ ok: boolean }>('/device/leave-line', {
      method: 'POST',
      body: JSON.stringify({ threadId }),
    }),
  /** The user's pairing over Wi-Fi, the phones that show a code, and the runner's host. */
  pairing: (signal?: AbortSignal, threadId?: string) =>
    requestForThread<PhonePairingOverview>(threadId, '/device/pairing', { signal }),
  /** Start a pairing, in place of the previous one. Only this answer holds the QR code. */
  startPairing: (body: PhonePairingStart, threadId?: string) =>
    requestForThread<PhonePairingStarted>(threadId, '/device/pairing', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelPairing: (id: string, threadId?: string) =>
    requestForThread<{ ok: boolean }>(threadId, `/device/pairing/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  /** Connect a paired phone again, without a code. Takes some seconds when it is not found. */
  reconnectPhone: (id: string) =>
    request<PhoneReconnectAnswer>(`/device/phones/${encodeURIComponent(id)}/reconnect`, {
      method: 'POST',
    }),
  /** Disconnect a phone and take it off the list. */
  forgetPhone: (id: string) =>
    request<{ ok: boolean }>(`/device/phones/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Keep funny's helper app on a phone, or take it off. Installing goes on after the answer. */
  setPhoneHelper: (id: string, keep: boolean) =>
    request<{ helper: PhoneHelperState }>(`/device/phones/${encodeURIComponent(id)}/helper`, {
      method: 'PUT',
      body: JSON.stringify({ keep }),
    }),
  /** An agent's request for a phone, on the runner of its thread. */
  phoneRequest: (threadId: string, id: string) =>
    requestForThread<PhoneRequestView>(
      threadId,
      `/device/phone-requests/${encodeURIComponent(id)}`,
    ),
  declinePhoneRequest: (threadId: string, id: string) =>
    requestForThread<PhoneRequestView>(
      threadId,
      `/device/phone-requests/${encodeURIComponent(id)}/decline`,
      { method: 'POST' },
    ),
  /** A running emulator's network profile and snapshots. */
  emulatorState: (serial: string, signal?: AbortSignal) =>
    request<EmulatorState>(`/device/emulator?serial=${encodeURIComponent(serial)}`, { signal }),
  /** Rotate, change the network, or save / load / delete a snapshot; answers the state afterwards. */
  emulatorControl: (body: EmulatorControlBody) =>
    request<EmulatorState>('/device/emulator', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /**
   * Live touch: a gesture's operations as they happen. The runner answers once
   * it played them (`lib/device-touch-sender.ts` keeps one request in flight).
   */
  touch: (serial: string, ops: DeviceTouchOp[]) =>
    request<{ ok: boolean }>('/device/touch', {
      method: 'POST',
      body: JSON.stringify({ serial, ops }),
    }),
  input: (body: DeviceInputBody) =>
    request<{ ok: boolean }>('/device/input', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logs: (
    serial: string,
    options?: { lines?: number; level?: string; clear?: boolean },
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({ serial });
    if (options?.lines) params.set('lines', String(options.lines));
    if (options?.level) params.set('level', options.level);
    if (options?.clear) params.set('clear', 'true');
    return request<{ logs: string }>(`/device/logs?${params.toString()}`, { signal });
  },
  /**
   * Start, renew or stop the device's live video (`device-session:stream`
   * events). `fresh` asks for a keyframe: the panel just opened, or lost a frame.
   */
  stream: (
    action: 'start' | 'stop',
    serial: string,
    options?: { quality?: StreamQuality; fresh?: boolean },
  ) =>
    request<DeviceStreamAnswer>('/device/stream', {
      method: 'POST',
      body: JSON.stringify({ action, serial, ...options }),
    }),
  /** One capture at the chosen quality (the device's size comes with it). */
  screenFrame: (serial: string, quality: StreamQuality, signal?: AbortSignal) =>
    ResultAsync.fromPromise(
      fetchScreenFrame(
        urlInThread(
          `/api/device/screen?serial=${encodeURIComponent(serial)}&quality=${quality}&t=${Date.now()}`,
        ),
        signal,
      ),
      (error): DomainError => ({
        type: 'INTERNAL',
        message: error instanceof Error ? error.message : String(error),
      }),
    ),
};
