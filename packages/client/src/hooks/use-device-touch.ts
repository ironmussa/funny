import { type DeviceTouchPoint, MAX_SCROLL_STEPS } from '@funny/shared/device-touch';
import { type PointerEvent, type RefObject, useEffect, useMemo, useRef, useState } from 'react';

import { toast } from '@/components/ui/toast';
import { deviceApi } from '@/lib/api/device';
import { createTouchSender } from '@/lib/device-touch-sender';

import { useStableCallback } from './use-stable-callback';

/** The picture or the video of the device's screen: what the user touches. */
export type ScreenSurface = HTMLImageElement | HTMLCanvasElement;

interface Size {
  width: number;
  height: number;
}

/** Wheel distance (in pixels) that makes one wheel step on the device: one notch of a mouse. */
const WHEEL_STEP_PX = 100;
/** A trackpad pinch ends when no pinch event came for this long. */
const WHEEL_PINCH_END_MS = 200;
/** How far apart the two fingers of a trackpad pinch start, in device pixels. */
const WHEEL_PINCH_START_SPREAD = 300;
const WHEEL_PINCH_MIN_SPREAD = 40;
/** How much one pixel of pinch changes the fingers' spread. */
const WHEEL_PINCH_RATE = 0.01;

/** The surface's own size in device pixels (the device's, else the picture's). */
function surfaceDeviceSize(surface: ScreenSurface, device: Size): Size | null {
  const width = device.width || (surface instanceof HTMLImageElement ? surface.naturalWidth : 0);
  const height = device.height || (surface instanceof HTMLImageElement ? surface.naturalHeight : 0);
  return width && height ? { width, height } : null;
}

/** A point of the window on the device's screen, in its own pixels, kept on the screen. */
function mapClientToDevice(
  surface: ScreenSurface,
  clientX: number,
  clientY: number,
  device: Size,
): DeviceTouchPoint | null {
  const size = surfaceDeviceSize(surface, device);
  if (!size) return null;
  const rect = surface.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return { x: Math.round(rx * size.width), y: Math.round(ry * size.height) };
}

/** The second finger of a mouse pinch: the first mirrored through the screen's center. */
function mirroredFinger(point: DeviceTouchPoint, size: Size): DeviceTouchPoint {
  return { x: size.width - point.x, y: size.height - point.y };
}

/** Two fingers `spread` apart, side by side around `center`, kept on the screen. */
function fingersAround(center: DeviceTouchPoint, spread: number, size: Size): DeviceTouchPoint[] {
  const half = spread / 2;
  const clampX = (x: number) => Math.round(Math.max(0, Math.min(size.width, x)));
  return [
    { x: clampX(center.x - half), y: center.y },
    { x: clampX(center.x + half), y: center.y },
  ];
}

/** Wheel steps of a turn, and what is left below one step for the next turn. */
interface WheelSteps {
  steps: number;
  rest: number;
}

/** Wheel steps of a turn, with what is left below one step kept for the next turn. */
function takeSteps(total: number): WheelSteps {
  const steps = Math.trunc(total / WHEEL_STEP_PX);
  const clamped = Math.max(-MAX_SCROLL_STEPS, Math.min(MAX_SCROLL_STEPS, steps));
  return { steps: clamped, rest: total - steps * WHEEL_STEP_PX };
}

/** Pixels per unit of `WheelEvent.deltaMode`: pixels, lines, pages. */
const WHEEL_DELTA_MODE_PX = [1, 40, 800] as const;

interface WheelDelta {
  dx: number;
  dy: number;
}

/** A wheel event's distance in pixels, whatever unit the browser reports it in. */
function wheelPixels(event: WheelEvent): WheelDelta {
  const scale = WHEEL_DELTA_MODE_PX[event.deltaMode] ?? 1;
  return { dx: event.deltaX * scale, dy: event.deltaY * scale };
}

/** Where a finger is drawn over the stage, in its CSS pixels. */
interface FingerMark {
  /** Which finger: 0 under the pointer, 1 the other one. */
  finger: number;
  left: number;
  top: number;
}

/** Where a pinch's fingers are drawn over the stage. */
function fingerMarksFor(
  stage: HTMLElement | null,
  surface: ScreenSurface,
  device: Size,
  points: DeviceTouchPoint[],
): FingerMark[] | null {
  const size = surfaceDeviceSize(surface, device);
  if (!stage || !size) return null;
  const rect = surface.getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();
  return points.map((p, finger) => ({
    finger,
    left: rect.left - stageRect.left + (p.x / size.width) * rect.width,
    top: rect.top - stageRect.top + (p.y / size.height) * rect.height,
  }));
}

function isSurface(target: EventTarget | null): target is ScreenSurface {
  return (
    (target instanceof HTMLCanvasElement || target instanceof HTMLImageElement) &&
    target.dataset.deviceSurface === 'true'
  );
}

/**
 * Wheel listener on the stage: non-passive so the page neither scrolls nor
 * zooms under the device's screen. Returns its cleanup function.
 */
function attachWheelTouch(
  stage: HTMLElement,
  opts: {
    sender: ReturnType<typeof createTouchSender>;
    currentSize: () => Size;
    isGestureActive: () => boolean;
    onFingerMarks: (marks: FingerMark[] | null) => void;
  },
): () => void {
  let scrollRest = { dx: 0, dy: 0 };
  let pinch: { center: DeviceTouchPoint; spread: number; timer: number } | null = null;

  const endPinch = () => {
    pinch = null;
    opts.onFingerMarks(null);
    opts.sender.push({ kind: 'up' });
  };

  const onWheel = (event: WheelEvent) => {
    if (!isSurface(event.target) || opts.isGestureActive()) return;
    event.preventDefault();
    const surface = event.target;
    const size = surfaceDeviceSize(surface, opts.currentSize());
    const point = mapClientToDevice(surface, event.clientX, event.clientY, opts.currentSize());
    if (!size || !point) return;
    const { dx, dy } = wheelPixels(event);

    if (event.ctrlKey) {
      // Chrome reports a trackpad pinch as a wheel with Ctrl: up spreads the fingers.
      if (pinch) {
        window.clearTimeout(pinch.timer);
      } else {
        pinch = { center: point, spread: WHEEL_PINCH_START_SPREAD, timer: 0 };
        const points = fingersAround(point, pinch.spread, size);
        opts.sender.push({ kind: 'down', points });
      }
      const maxSpread = Math.min(size.width, size.height) * 0.9;
      pinch.spread = Math.max(
        WHEEL_PINCH_MIN_SPREAD,
        Math.min(maxSpread, pinch.spread * Math.exp(-dy * WHEEL_PINCH_RATE)),
      );
      const points = fingersAround(pinch.center, pinch.spread, size);
      opts.sender.push({ kind: 'move', points });
      opts.onFingerMarks(fingerMarksFor(stage, surface, opts.currentSize(), points));
      pinch.timer = window.setTimeout(endPinch, WHEEL_PINCH_END_MS);
      return;
    }

    const x = takeSteps(scrollRest.dx + dx);
    const y = takeSteps(scrollRest.dy + dy);
    scrollRest = { dx: x.rest, dy: y.rest };
    if (x.steps === 0 && y.steps === 0) return;
    opts.sender.push({ kind: 'scroll', x: point.x, y: point.y, dx: x.steps, dy: y.steps });
  };

  stage.addEventListener('wheel', onWheel, { passive: false });
  return () => {
    stage.removeEventListener('wheel', onWheel);
    if (pinch) {
      window.clearTimeout(pinch.timer);
      endPinch();
    }
  };
}

/**
 * Live touch on the device's screen (`lib/device-touch-sender.ts`):
 *
 * - press, drag and release: one finger that follows the mouse (a tap, a
 *   long press, a swipe, a scroll of a list, pulling down notifications);
 * - Ctrl (or ⌘) while pressing: a pinch, the second finger mirrored through
 *   the screen's center, as the Android emulator's own window does it;
 * - a trackpad pinch (or Ctrl + wheel): two fingers spreading or closing
 *   around the pointer;
 * - the wheel: scrolls what is under the pointer.
 *
 * `stageRef` is the element that holds the surface: it takes the wheel (which
 * must not scroll the page) and the marks of a pinch's fingers.
 */
export function useDeviceTouch({
  serial,
  deviceSize,
  stageRef,
  onGestureEnd,
}: {
  serial: string;
  deviceSize: Size;
  stageRef: RefObject<HTMLElement | null>;
  onGestureEnd: () => void;
}) {
  const gestureEnded = useStableCallback(onGestureEnd);
  // Read when an event arrives: the wheel listener is not set again for a new size.
  const currentSize = useStableCallback(() => deviceSize);

  const sender = useMemo(
    () =>
      createTouchSender({
        send: async (ops) => deviceApi.touch(serial, ops),
        onError: (message) => toast.error(message),
        onSent: (ops) => {
          if (ops.some((op) => op.kind === 'up' || op.kind === 'scroll')) gestureEnded();
        },
      }),
    [serial, gestureEnded],
  );

  const gestureRef = useRef<{ pointerId: number; pinch: boolean } | null>(null);
  const [fingerMarks, setFingerMarks] = useState<FingerMark[] | null>(null);

  const markFingers = (surface: ScreenSurface, points: DeviceTouchPoint[]) =>
    setFingerMarks(fingerMarksFor(stageRef.current, surface, currentSize(), points));

  const fingersAt = (
    surface: ScreenSurface,
    event: PointerEvent<ScreenSurface>,
    pinch: boolean,
  ) => {
    const point = mapClientToDevice(surface, event.clientX, event.clientY, currentSize());
    const size = surfaceDeviceSize(surface, currentSize());
    if (!point || !size) return null;
    return pinch ? [point, mirroredFinger(point, size)] : [point];
  };

  const onPointerDown = (event: PointerEvent<ScreenSurface>) => {
    if (event.button !== 0 || gestureRef.current) return;
    const surface = event.currentTarget;
    const pinch = event.ctrlKey || event.metaKey;
    const points = fingersAt(surface, event, pinch);
    if (!points) return;
    try {
      // Moves outside the picture still belong to the gesture (kept on its edge).
      surface.setPointerCapture?.(event.pointerId);
    } catch {
      // A synthetic pointer cannot be captured; the gesture still works over the picture.
    }
    gestureRef.current = { pointerId: event.pointerId, pinch };
    sender.push({ kind: 'down', points });
    if (pinch) markFingers(surface, points);
  };

  const onPointerMove = (event: PointerEvent<ScreenSurface>) => {
    const gesture = gestureRef.current;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const points = fingersAt(event.currentTarget, event, gesture.pinch);
    if (!points) return;
    sender.push({ kind: 'move', points });
    if (gesture.pinch) markFingers(event.currentTarget, points);
  };

  const endGesture = (event: PointerEvent<ScreenSurface>) => {
    const gesture = gestureRef.current;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gestureRef.current = null;
    setFingerMarks(null);
    sender.push({ kind: 'up' });
  };

  // The wheel: a listener of our own, since React's is passive and the page
  // must not scroll (or zoom, with Ctrl) under the device's screen.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    return attachWheelTouch(stage, {
      sender,
      currentSize,
      isGestureActive: () => gestureRef.current !== null,
      onFingerMarks: setFingerMarks,
    });
  }, [sender, stageRef, currentSize]);

  return {
    fingerMarks,
    surfaceProps: {
      'data-device-surface': 'true',
      onPointerDown,
      onPointerMove,
      onPointerUp: endGesture,
      onPointerCancel: endGesture,
      onLostPointerCapture: endGesture,
    },
  };
}
