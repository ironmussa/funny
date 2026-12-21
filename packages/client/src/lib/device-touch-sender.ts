import {
  coalesceTouchOps,
  DEVICE_TOUCH_MAX_PER_SECOND,
  type DeviceTouchOp,
} from '@funny/shared/device-touch';
import type { Result } from 'neverthrow';

/** Starts a new gesture: after a failure, what is sent again begins with one of these. */
const startsGesture = (op: DeviceTouchOp) => op.kind === 'down' || op.kind === 'scroll';

export interface TouchSender {
  push(op: DeviceTouchOp): void;
}

/**
 * Sends a device's touch operations in order, one request at a time and at
 * most `DEVICE_TOUCH_MAX_PER_SECOND` a second: what arrives while a request
 * runs or waits for its turn is held, with its moves merged into the last one
 * (`coalesceTouchOps`). The runner answers once it played them, so the finger
 * follows the mouse as closely as the connection allows, never falls further
 * behind than one request, and a long drag cannot flood the server.
 *
 * A failed request ends its gesture: the rest of it is dropped until the next
 * `down` or wheel turn, so one gesture shows one error.
 */
export function createTouchSender({
  send,
  onError,
  onSent,
  minIntervalMs = 1000 / DEVICE_TOUCH_MAX_PER_SECOND,
}: {
  send: (ops: DeviceTouchOp[]) => PromiseLike<Result<unknown, { message: string }>>;
  onError: (message: string) => void;
  onSent?: (ops: DeviceTouchOp[]) => void;
  /** Least time between the starts of two requests. */
  minIntervalMs?: number;
}): TouchSender {
  let pending: DeviceTouchOp[] = [];
  let inFlight = false;
  let dropping = false;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let waitTimer: ReturnType<typeof setTimeout> | null = null;

  const flush = async () => {
    if (inFlight || waitTimer || pending.length === 0) return;
    const wait = lastSentAt + minIntervalMs - Date.now();
    if (wait > 0) {
      waitTimer = setTimeout(() => {
        waitTimer = null;
        void flush();
      }, wait);
      return;
    }
    const ops = coalesceTouchOps(pending);
    pending = [];
    inFlight = true;
    lastSentAt = Date.now();
    const res = await send(ops);
    inFlight = false;
    if (res.isErr()) {
      const restart = pending.findIndex(startsGesture);
      dropping = restart < 0;
      pending = restart < 0 ? [] : pending.slice(restart);
      onError(res.error.message);
    } else {
      onSent?.(ops);
    }
    void flush();
  };

  return {
    push(op) {
      if (startsGesture(op)) dropping = false;
      else if (dropping) return;
      pending.push(op);
      void flush();
    },
  };
}
