import type { StreamQuality } from '@funny/shared/stream-quality';
import { useEffect, useRef } from 'react';

import { browserSessionClient } from '@/lib/browser-session-client';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useStreamQuality } from '@/stores/stream-quality-store';

/** Wait this long after the panel stops resizing before telling the runner. */
const RESIZE_SETTLE_MS = 300;

/** The runner refuses a larger size (`MAX_DISPLAY` in its `stream-settings.ts`). */
const MAX_DISPLAY_PX = 16_384;

/** The canvas size on screen in device pixels: the most detail the panel can show. */
export function displaySizeOf(
  rect: { width: number; height: number },
  devicePixelRatio: number,
): { width: number; height: number } | null {
  // A zoomed page on a wide, dense screen can pass the limit: same shape, at the limit.
  const longest = Math.max(rect.width, rect.height) * devicePixelRatio;
  const scale = devicePixelRatio * Math.min(1, MAX_DISPLAY_PX / longest);
  const width = Math.round(rect.width * scale);
  const height = Math.round(rect.height * scale);
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * Tells the runner the chosen frame quality and the size the canvas shows
 * frames at, so it sends frames no larger than that (`stream-settings.ts` on the
 * runner). Sent when the session or the quality changes, and once the panel has
 * stopped resizing.
 */
export function useStreamSettings(canvasRef: React.RefObject<HTMLCanvasElement | null>) {
  const sessionId = useBrowserPanelStore((s) => s.sessionId);
  const quality = useStreamQuality('browser');
  const lastSent = useRef<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!sessionId || !canvas) return;
    lastSent.current = null;

    const send = (q: StreamQuality) => {
      const size = displaySizeOf(canvas.getBoundingClientRect(), window.devicePixelRatio || 1);
      if (!size) return;
      const key = `${q}:${size.width}x${size.height}`;
      if (key === lastSent.current) return;
      lastSent.current = key;
      browserSessionClient.input(sessionId, {
        kind: 'stream',
        streamQuality: q,
        displayWidth: size.width,
        displayHeight: size.height,
      });
    };

    send(quality);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => send(quality), RESIZE_SETTLE_MS);
    });
    observer.observe(canvas);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [sessionId, quality, canvasRef]);
}
