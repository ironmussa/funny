import { describe, expect, test } from 'bun:test';

import { coalesceTouchOps, deviceTouchBodySchema, type DeviceTouchOp } from '../device-touch';

describe('coalesceTouchOps', () => {
  test('keeps the last of moves in a row, and every down and up', () => {
    const ops: DeviceTouchOp[] = [
      { kind: 'down', points: [{ x: 1, y: 1 }] },
      { kind: 'move', points: [{ x: 2, y: 2 }] },
      { kind: 'move', points: [{ x: 3, y: 3 }] },
      { kind: 'up' },
      { kind: 'down', points: [{ x: 9, y: 9 }] },
      { kind: 'move', points: [{ x: 8, y: 8 }] },
    ];
    expect(coalesceTouchOps(ops)).toEqual([
      { kind: 'down', points: [{ x: 1, y: 1 }] },
      { kind: 'move', points: [{ x: 3, y: 3 }] },
      { kind: 'up' },
      { kind: 'down', points: [{ x: 9, y: 9 }] },
      { kind: 'move', points: [{ x: 8, y: 8 }] },
    ]);
  });

  test('adds up wheel steps in a row, at the last point, within the limit', () => {
    expect(
      coalesceTouchOps([
        { kind: 'scroll', x: 1, y: 1, dx: 0, dy: 4 },
        { kind: 'scroll', x: 2, y: 2, dx: 1, dy: 9 },
      ]),
    ).toEqual([{ kind: 'scroll', x: 2, y: 2, dx: 1, dy: 10 }]);
  });
});

describe('deviceTouchBodySchema', () => {
  test('refuses three fingers and an empty batch', () => {
    const finger = { x: 1, y: 1 };
    expect(
      deviceTouchBodySchema.safeParse({
        serial: 'emulator-5554',
        ops: [{ kind: 'down', points: [finger, finger, finger] }],
      }).success,
    ).toBe(false);
    expect(deviceTouchBodySchema.safeParse({ serial: 'emulator-5554', ops: [] }).success).toBe(
      false,
    );
  });
});
