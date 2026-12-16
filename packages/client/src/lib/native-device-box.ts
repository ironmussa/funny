/**
 * Where an embedded (native) browser tab sits in the panel when it shows a
 * device size: centered, at the device's size, or scaled down to fit. The page
 * keeps the device's CSS width because its zoom is that scale (`zoom`): the
 * view is `device × zoom` pixels and the page lays out at `view / zoom`.
 */

/** Chromium's smallest page zoom; below it the box overflows the panel. */
export const MIN_NATIVE_ZOOM = 0.25;

export interface PanelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NativeDeviceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The page zoom, at most 1: a device larger than the panel shows scaled down. */
  zoom: number;
}

export function nativeDeviceBox(
  panel: PanelRect,
  device: { width: number; height: number },
): NativeDeviceBox {
  const fit = Math.min(1, panel.width / device.width, panel.height / device.height);
  const zoom = Math.max(MIN_NATIVE_ZOOM, Math.floor(fit * 1000) / 1000);
  const width = Math.round(device.width * zoom);
  const height = Math.round(device.height * zoom);
  return {
    x: Math.round(panel.left + Math.max(0, (panel.width - width) / 2)),
    y: Math.round(panel.top + Math.max(0, (panel.height - height) / 2)),
    width,
    height,
    zoom,
  };
}
