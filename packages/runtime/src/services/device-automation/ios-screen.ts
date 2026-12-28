/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: ios-engine
 *
 * One frame of an iOS screen for the Device panel. Its size is given in points,
 * the unit of a touch, while the picture may have twice as many pixels.
 */

import { ResultAsync } from 'neverthrow';

import type { DeviceToolError } from './device-adb.js';
import type { DeviceFrame, DeviceFrameOptions } from './device-screen.js';
import { iosEngine } from './ios-engine.js';

export function captureIosFrame(
  udid: string,
  { maxWidth, quality }: DeviceFrameOptions,
  screenshot = (serial: string) => iosEngine().screenshot(serial, 2),
): ResultAsync<DeviceFrame, DeviceToolError> {
  return screenshot(udid).andThen(({ png, width, height }) =>
    ResultAsync.fromPromise(
      (async () => {
        const image = new Bun.Image(png);
        const pixels = (await image.metadata()).width;
        const bytes = await image.resize(Math.min(maxWidth, pixels)).jpeg({ quality }).bytes();
        return { bytes, contentType: 'image/jpeg' as const, width, height };
      })(),
      (error): DeviceToolError => ({
        code: 'command-failed',
        message: `Could not encode the device frame: ${String(error)}`,
      }),
    ),
  );
}
