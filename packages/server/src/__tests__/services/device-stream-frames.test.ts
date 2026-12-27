/**
 * A frame of a device's live video goes to the browser inline as a binary
 * `Buffer` attachment with only its declared fields; a frame no device sends
 * is dropped.
 */
import { describe, expect, test } from 'bun:test';

import { deviceStreamPublication } from '../../services/device-stream-frames.js';

const frameBytes = Buffer.from([0, 0, 0, 1, 0x65, 0xb8, 1]);
const frame = frameBytes.toString('base64');

describe('deviceStreamPublication', () => {
  test('sends the frame on as a binary Buffer with its declared fields only', () => {
    const out = deviceStreamPublication({
      type: 'device-session:stream',
      data: {
        serial: 'emulator-5554',
        seq: 4.2,
        width: 720,
        height: 1600,
        at: 9,
        key: true,
        data: frame,
        extra: 'not part of a frame',
      },
    });
    expect(out).toEqual({
      type: 'device-session:stream',
      threadId: '',
      data: {
        serial: 'emulator-5554',
        seq: 4,
        width: 720,
        height: 1600,
        at: 9,
        key: true,
        data: frameBytes,
      },
    });
    expect(out).toMatchObject({ data: { data: expect.any(Buffer) } });
  });

  test('drops a frame without bytes or without its device', () => {
    expect(
      deviceStreamPublication({
        type: 'device-session:stream',
        data: { serial: 'emulator-5554', seq: 1 },
      }),
    ).toBeNull();
    expect(
      deviceStreamPublication({ type: 'device-session:stream', data: { seq: 1, data: frame } }),
    ).toBeNull();
  });

  test('drops a frame larger than any device sends', () => {
    const huge = 'A'.repeat(Math.ceil((1024 * 1024) / 3) * 4 + 4);
    expect(
      deviceStreamPublication({
        type: 'device-session:stream',
        data: { serial: 'emulator-5554', seq: 1, key: true, data: huge },
      }),
    ).toBeNull();
  });
});
