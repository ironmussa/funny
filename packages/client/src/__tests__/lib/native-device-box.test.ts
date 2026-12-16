import { describe, expect, test } from 'bun:test';

import { MIN_NATIVE_ZOOM, nativeDeviceBox } from '@/lib/native-device-box';

const panel = { left: 100, top: 50, width: 800, height: 900 };

describe('nativeDeviceBox', () => {
  test('a device that fits sits centered at its own size, unzoomed', () => {
    expect(nativeDeviceBox(panel, { width: 390, height: 844 })).toEqual({
      x: 100 + 205,
      y: 50 + 28,
      width: 390,
      height: 844,
      zoom: 1,
    });
  });

  test('a device larger than the panel is scaled down to fit, keeping its shape', () => {
    const box = nativeDeviceBox(panel, { width: 820, height: 1180 });
    expect(box.zoom).toBeCloseTo(900 / 1180, 2);
    expect(box.height).toBeLessThanOrEqual(900);
    expect(box.width).toBeLessThanOrEqual(800);
    expect(box.width / box.height).toBeCloseTo(820 / 1180, 2);
    expect(box.x).toBe(Math.round(100 + (800 - box.width) / 2));
    expect(box.y - 50).toBeLessThanOrEqual(1);
  });

  test('the zoom never goes below what Chromium allows', () => {
    const box = nativeDeviceBox(
      { left: 0, top: 0, width: 100, height: 100 },
      {
        width: 1024,
        height: 1366,
      },
    );
    expect(box.zoom).toBe(MIN_NATIVE_ZOOM);
    expect(box.x).toBe(0);
  });
});
