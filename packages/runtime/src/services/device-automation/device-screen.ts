/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * One frame of an Android screen for the Device panel's stream, as a small JPEG.
 *
 * `screencap -p` makes the device encode a PNG (~0.5 s and ~1.6 MB for a
 * 1080×2400 emulator). The raw capture is quicker on the device (~0.3 s); its
 * RGBA pixels are wrapped in a BMP header, a format `Bun.Image` decodes, then
 * scaled down and encoded as JPEG on the runner (~30 ms, ~150 KB). The frame
 * keeps the device's own size in `width` / `height`, so a tap on the scaled
 * picture still lands on the right device pixel. A capture that cannot be read
 * this way falls back to the device's PNG.
 */

import { ResultAsync } from 'neverthrow';

import { runAdbBinary, type DeviceToolError } from './device-adb.js';

/** A raw capture of a large phone is bigger than adb's default output buffer. */
const RAW_MAX_BUFFER = 64 * 1024 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** `screencap` pixel formats with four bytes per pixel in R, G, B, A order. */
const RGBA_8888 = 1;
const RGBX_8888 = 2;
const BMP_HEADER_BYTES = 14 + 108;

export interface DeviceFrameOptions {
  /** Widest picture to send; a narrower screen is not enlarged. */
  maxWidth: number;
  /** JPEG quality, 1 to 100. */
  quality: number;
}

export interface DeviceFrame {
  bytes: Uint8Array;
  contentType: 'image/jpeg' | 'image/png';
  /** The device screen's size in pixels (not the picture's). */
  width: number;
  height: number;
}

interface RawCapture {
  width: number;
  height: number;
  format: number;
  pixels: Uint8Array;
}

/**
 * Read `screencap`'s raw output: width, height and pixel format, then (since
 * Android 11) a colour space word, then the pixels. The header length is what
 * is left once the pixels are counted.
 */
export function parseRawScreencap(buf: Uint8Array): RawCapture | null {
  if (buf.length < 12) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const format = view.getUint32(8, true);
  if (!width || !height || (format !== RGBA_8888 && format !== RGBX_8888)) return null;
  const headerLength = buf.length - width * height * 4;
  if (headerLength !== 12 && headerLength !== 16) return null;
  return { width, height, format, pixels: buf.subarray(headerLength) };
}

/** A top-down 32-bit BMP (BITMAPV4HEADER with R, G, B, A masks) around RGBA pixels. */
export function rgbaToBmp(capture: RawCapture): Uint8Array {
  const { width, height, pixels, format } = capture;
  const out = new Uint8Array(BMP_HEADER_BYTES + pixels.length);
  const view = new DataView(out.buffer);
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  view.setUint32(2, out.length, true);
  view.setUint32(10, BMP_HEADER_BYTES, true);
  view.setUint32(14, 108, true);
  view.setInt32(18, width, true);
  view.setInt32(22, -height, true); // negative: rows top to bottom, as captured
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true);
  view.setUint32(30, 3, true); // BI_BITFIELDS
  view.setUint32(34, pixels.length, true);
  view.setUint32(54, 0x000000ff, true);
  view.setUint32(58, 0x0000ff00, true);
  view.setUint32(62, 0x00ff0000, true);
  view.setUint32(66, format === RGBA_8888 ? 0xff000000 : 0, true);
  view.setUint32(70, 0x73524742, true); // 'sRGB'
  out.set(pixels, BMP_HEADER_BYTES);
  return out;
}

function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function encodeJpeg(
  capture: RawCapture,
  options: DeviceFrameOptions,
): ResultAsync<DeviceFrame, DeviceToolError> {
  const width = Math.min(options.maxWidth, capture.width);
  return ResultAsync.fromPromise(
    new Bun.Image(rgbaToBmp(capture)).resize(width).jpeg({ quality: options.quality }).bytes(),
    (error): DeviceToolError => ({
      code: 'command-failed',
      message: `Could not encode the device frame: ${String(error)}`,
    }),
  ).map((bytes) => ({
    bytes,
    contentType: 'image/jpeg' as const,
    width: capture.width,
    height: capture.height,
  }));
}

function capturePng(serial: string): ResultAsync<DeviceFrame, DeviceToolError> {
  return runAdbBinary(['exec-out', 'screencap', '-p'], { serial, timeoutMs: 10_000 }).map((png) => {
    const size = pngSize(png) ?? { width: 0, height: 0 };
    return { bytes: new Uint8Array(png), contentType: 'image/png' as const, ...size };
  });
}

/** One frame of the device's screen: a scaled JPEG, or the device's PNG when the raw capture cannot be read. */
export function captureDeviceFrame(
  serial: string,
  options: DeviceFrameOptions,
): ResultAsync<DeviceFrame, DeviceToolError> {
  return runAdbBinary(['exec-out', 'screencap'], {
    serial,
    timeoutMs: 10_000,
    maxBuffer: RAW_MAX_BUFFER,
  }).andThen((raw) => {
    const capture = parseRawScreencap(raw);
    if (!capture) return capturePng(serial);
    return encodeJpeg(capture, options).orElse(() => capturePng(serial));
  });
}
