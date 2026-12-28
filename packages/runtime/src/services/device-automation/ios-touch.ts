/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 * @domain depends: ios-engine
 *
 * The Device panel's live touch on an iOS device (openspec `ios-devices`, D6).
 * XCTest plays whole gestures and has no finger that can be held down from
 * outside, so a gesture is collected from its `down` to its `up` and played then.
 */

import type { DeviceTouchOp, DeviceTouchPoint } from '@funny/shared/device-touch';
import { okAsync, type ResultAsync } from 'neverthrow';

import type { DeviceToolError } from './device-adb.js';
import { type IosEngine, iosEngine, type IosInput } from './ios-engine.js';

/** A finger that moved less than this, in points, did not mean to move. */
const STILL_POINTS = 10;
const LONG_PRESS_MS = 500;
/** A drag shorter than this is a flick, whose scroll goes on by itself. */
const FLICK_MS = 250;
const MAX_GESTURE_MS = 5_000;
/** Points one step of the mouse wheel scrolls. */
const WHEEL_POINTS = 60;
/** Two fingers that kept their distance within this are a pan, not a pinch. */
const PINCH_TOLERANCE = 0.08;

const distance = (a: DeviceTouchPoint, b: DeviceTouchPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (points: readonly DeviceTouchPoint[]): DeviceTouchPoint => ({
  x: Math.round(points.reduce((sum, { x }) => sum + x, 0) / points.length),
  y: Math.round(points.reduce((sum, { y }) => sum + y, 0) / points.length),
});

/** What the fingers did between `down` and `up`. */
export function gestureOf(
  start: readonly DeviceTouchPoint[],
  end: readonly DeviceTouchPoint[],
  heldMs: number,
): IosInput {
  const from = middle(start);
  const to = middle(end);
  const durationMs = Math.min(Math.max(heldMs, 50), MAX_GESTURE_MS);
  if (start.length === 2 && end.length === 2) {
    const before = Math.max(distance(start[0], start[1]), 1);
    const scale = Math.min(Math.max(distance(end[0], end[1]) / before, 0.1), 10);
    if (Math.abs(scale - 1) > PINCH_TOLERANCE) return { kind: 'pinch', scale, at: from };
    return { kind: 'pan', from, to, durationMs, fingers: 2 };
  }
  if (distance(from, to) < STILL_POINTS) {
    return heldMs >= LONG_PRESS_MS
      ? { kind: 'long_press', at: from, durationMs }
      : { kind: 'tap', at: from };
  }
  return heldMs < FLICK_MS
    ? { kind: 'swipe', from, to }
    : { kind: 'pan', from, to, durationMs, fingers: 1 };
}

/** A wheel that turns down moves the content up: the finger goes the other way. */
function scrollOf({ x, y, dx, dy }: Extract<DeviceTouchOp, { kind: 'scroll' }>): IosInput | null {
  if (dx === 0 && dy === 0) return null;
  const to = {
    x: Math.max(x - dx * WHEEL_POINTS, 1),
    y: Math.max(y - dy * WHEEL_POINTS, 1),
  };
  return { kind: 'pan', from: { x, y }, to, durationMs: 200, fingers: 1 };
}

interface Finger {
  start: DeviceTouchPoint[];
  last: DeviceTouchPoint[];
  at: number;
}

export function createIosTouch(deps: {
  engine: () => Pick<IosEngine, 'input'>;
  now: () => number;
}) {
  const fingers = new Map<string, Finger>();

  /** The gesture an operation completes, if any. */
  function collect(serial: string, op: DeviceTouchOp): IosInput | null {
    const held = fingers.get(serial);
    switch (op.kind) {
      case 'down':
        fingers.set(serial, { start: op.points, last: op.points, at: deps.now() });
        return null;
      case 'move':
        if (held) held.last = op.points;
        return null;
      case 'up':
        fingers.delete(serial);
        return held ? gestureOf(held.start, held.last, deps.now() - held.at) : null;
      case 'scroll':
        return scrollOf(op);
    }
  }

  return {
    /** Answers once the gestures these operations complete were played. */
    apply(serial: string, ops: readonly DeviceTouchOp[]): ResultAsync<void, DeviceToolError> {
      const gestures = ops.flatMap((op) => collect(serial, op) ?? []);
      let played: ResultAsync<void, DeviceToolError> = okAsync(undefined);
      for (const gesture of gestures) {
        played = played.andThen(() => deps.engine().input(serial, gesture));
      }
      return played;
    },
  };
}

export const iosTouch = createIosTouch({ engine: iosEngine, now: Date.now });
