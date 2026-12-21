import { request, urlInThread } from './_core';

export interface ConnectedDeviceDTO {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
  isEmulator: boolean;
}

export interface DeviceStatusDTO {
  available: boolean;
  adbPath: string | null;
  emulatorPath: string | null;
  devices: ConnectedDeviceDTO[];
  avds: string[];
}

interface DeviceInputBody {
  serial: string;
  action: 'tap' | 'long_press' | 'swipe' | 'type' | 'key';
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  durationMs?: number;
  key?: string;
  text?: string;
}

export const deviceApi = {
  status: (signal?: AbortSignal) => request<DeviceStatusDTO>('/device/status', { signal }),
  start: (avd: string, options?: { headless?: boolean; wipeData?: boolean }) =>
    request<{ ok: boolean; pid: number | null }>('/device/start', {
      method: 'POST',
      body: JSON.stringify({ avd, ...options }),
    }),
  stop: (serial: string) =>
    request<{ ok: boolean }>('/device/stop', {
      method: 'POST',
      body: JSON.stringify({ serial }),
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
  screenUrl: (serial: string, nonce: number) =>
    urlInThread(`/api/device/screen?serial=${encodeURIComponent(serial)}&t=${nonce}`),
};
