/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * A frame of an Android device's live video (`device-session:stream`) arrives
 * from the runner with its bytes inline and goes on to the runner owner's
 * browsers the same way, through the check every stream's video shares
 * (video-stream-frames.ts), with the device it is of.
 */
import { z } from 'zod';

import type { BrowserEvent } from './runner-ports.js';
import { relayedVideoFrame } from './video-stream-frames.js';

const deviceSchema = z.object({ serial: z.string().min(1).max(200) });

/** The event to send the user's browsers for a device video frame, or null when it must be dropped. */
export function deviceStreamPublication(event: BrowserEvent): BrowserEvent | null {
  const device = deviceSchema.safeParse(event.data);
  const frame = relayedVideoFrame(event.data);
  if (!device.success || !frame) return null;
  return {
    type: 'device-session:stream',
    threadId: '',
    data: { serial: device.data.serial, ...frame },
  };
}
