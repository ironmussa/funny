import { create } from 'zustand';

interface Size {
  width: number;
  height: number;
}

/**
 * The live video of the Device panel's device in this tab: which device the
 * panel asked for, the device's own screen size (taps are in its pixels), and
 * the decoded video's size once a frame is on the canvas. The frames
 * themselves never enter the store: the decoder draws them
 * (`lib/realtime/device-stream.ts`).
 */
interface DeviceStreamState {
  /** The device whose video this tab asked for, or null when it shows none. */
  serial: string | null;
  /** The device screen's size in its own pixels, as it is turned now. */
  device: Size | null;
  /** The decoded video's size; null until a frame was drawn. */
  video: Size | null;
  /** The device cannot send video: the panel stays on single captures. */
  unavailable: boolean;
  begin: (serial: string) => void;
  applyDevice: (device: Size) => void;
  applyVideo: (video: Size) => void;
  markUnavailable: () => void;
  /** The video stopped; `begin` or the next frame brings it back. */
  clearVideo: () => void;
  end: () => void;
}

const sameSize = (a: Size | null, b: Size) => a?.width === b.width && a.height === b.height;

export const useDeviceStreamStore = create<DeviceStreamState>()((set) => ({
  serial: null,
  device: null,
  video: null,
  unavailable: false,
  begin: (serial) => set({ serial, device: null, video: null, unavailable: false }),
  applyDevice: (device) => set((state) => (sameSize(state.device, device) ? state : { device })),
  // Called for every decoded frame: an unchanged size must not notify anyone.
  applyVideo: (video) => set((state) => (sameSize(state.video, video) ? state : { video })),
  markUnavailable: () => set({ unavailable: true, video: null }),
  clearVideo: () => set((state) => (state.video ? { video: null } : state)),
  end: () => set({ serial: null, device: null, video: null, unavailable: false }),
}));
