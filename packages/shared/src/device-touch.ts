/**
 * Live touch on an Android device, as the Device panel sends it and the runner
 * plays it (`runtime/services/device-automation/device-touch.ts`).
 *
 * A gesture is one `down` (one finger, or two for a pinch), any number of
 * `move`s with the same number of fingers, and one `up`. Points are in the
 * device's own pixels, on the screen as it is shown (its current orientation).
 * `scroll` is a mouse wheel at a point, in wheel steps: positive is down / right,
 * as a browser reports it.
 */
import { z } from 'zod';

/** A pinch needs two fingers; the panel sends no more. */
export const MAX_TOUCH_POINTS = 2;
/** Operations in one request: a request carries what piled up while the previous one ran. */
export const MAX_TOUCH_OPS = 64;
/**
 * Touch requests a panel sends per second at most; what happens in between is
 * merged into the next one. Enough for a finger that follows the mouse, and
 * well inside the server's own bucket for this route (`OWN_BUCKET_LIMITS`).
 */
export const DEVICE_TOUCH_MAX_PER_SECOND = 30;
/** Wheel steps in one `scroll`; a larger turn of the wheel is cut to this. */
export const MAX_SCROLL_STEPS = 10;

const coordinate = z.number().int().min(0).max(100_000);
const touchPointSchema = z.object({ x: coordinate, y: coordinate });
const touchPointsSchema = z.array(touchPointSchema).min(1).max(MAX_TOUCH_POINTS);
const scrollSteps = z.number().int().min(-MAX_SCROLL_STEPS).max(MAX_SCROLL_STEPS);

export const deviceTouchOpSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('down'), points: touchPointsSchema }),
  z.object({ kind: z.literal('move'), points: touchPointsSchema }),
  z.object({ kind: z.literal('up') }),
  z.object({
    kind: z.literal('scroll'),
    x: coordinate,
    y: coordinate,
    dx: scrollSteps,
    dy: scrollSteps,
  }),
]);

export const deviceTouchBodySchema = z.object({
  serial: z.string().trim().min(1).max(200),
  ops: z.array(deviceTouchOpSchema).min(1).max(MAX_TOUCH_OPS),
});

export type DeviceTouchPoint = z.infer<typeof touchPointSchema>;
export type DeviceTouchOp = z.infer<typeof deviceTouchOpSchema>;
export type DeviceTouchBody = z.infer<typeof deviceTouchBodySchema>;

function clampSteps(steps: number): number {
  return Math.max(-MAX_SCROLL_STEPS, Math.min(MAX_SCROLL_STEPS, steps));
}

/**
 * The same operations with what a later one makes useless dropped: of moves in
 * a row only the last position matters, and wheel steps in a row add up. A
 * `down` or an `up` is never dropped, so a gesture keeps its start and its end.
 */
export function coalesceTouchOps(ops: readonly DeviceTouchOp[]): DeviceTouchOp[] {
  const out: DeviceTouchOp[] = [];
  for (const op of ops) {
    const last = out.at(-1);
    if (op.kind === 'move' && last?.kind === 'move') {
      out[out.length - 1] = op;
    } else if (op.kind === 'scroll' && last?.kind === 'scroll') {
      out[out.length - 1] = {
        ...op,
        dx: clampSteps(last.dx + op.dx),
        dy: clampSteps(last.dy + op.dy),
      };
    } else {
      out.push(op);
    }
  }
  return out;
}
