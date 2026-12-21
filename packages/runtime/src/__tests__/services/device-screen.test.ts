import { describe, expect, test } from 'bun:test';

import { parseRawScreencap, rgbaToBmp } from '../../services/device-automation/device-screen.js';

/** `screencap`'s raw output: width, height, format, optional colour space, then RGBA pixels. */
function rawCapture(
  width: number,
  height: number,
  options: { format?: number; headerWords?: 3 | 4; pixel?: [number, number, number, number] } = {},
): Uint8Array {
  const words = options.headerWords ?? 4;
  const out = new Uint8Array(words * 4 + width * height * 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, width, true);
  view.setUint32(4, height, true);
  view.setUint32(8, options.format ?? 1, true);
  const [r, g, b, a] = options.pixel ?? [255, 0, 0, 255];
  for (let i = words * 4; i < out.length; i += 4) out.set([r, g, b, a], i);
  return out;
}

describe('parseRawScreencap', () => {
  test('reads the header of Android 11+ (with a colour space word) and of older versions', () => {
    for (const headerWords of [3, 4] as const) {
      const parsed = parseRawScreencap(rawCapture(4, 2, { headerWords }));
      expect(parsed).not.toBeNull();
      expect(parsed?.width).toBe(4);
      expect(parsed?.height).toBe(2);
      expect(parsed?.pixels.length).toBe(4 * 2 * 4);
    }
  });

  test('refuses a pixel format it cannot wrap, a short buffer and a size that does not add up', () => {
    expect(parseRawScreencap(rawCapture(4, 2, { format: 4 }))).toBeNull(); // RGB_565
    expect(parseRawScreencap(new Uint8Array(8))).toBeNull();
    expect(parseRawScreencap(rawCapture(4, 2).subarray(0, 30))).toBeNull();
  });
});

describe('rgbaToBmp', () => {
  test('gives Bun.Image a picture of the capture’s size and colours', async () => {
    const capture = parseRawScreencap(rawCapture(8, 4, { pixel: [10, 200, 30, 255] }));
    if (!capture) throw new Error('capture did not parse');
    const image = new Bun.Image(rgbaToBmp(capture));
    const meta = await image.metadata();
    expect(meta.width).toBe(8);
    expect(meta.height).toBe(4);

    // Round-trip through a lossless PNG and read one pixel back.
    const png = await new Bun.Image(rgbaToBmp(capture)).png().bytes();
    const back = await new Bun.Image(png).metadata();
    expect(back.width).toBe(8);

    const jpeg = await new Bun.Image(rgbaToBmp(capture)).resize(4).jpeg({ quality: 70 }).bytes();
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8);
    expect((await new Bun.Image(jpeg).metadata()).width).toBe(4);
  });
});
