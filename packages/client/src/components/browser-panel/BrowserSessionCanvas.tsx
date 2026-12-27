import { useEffect } from 'react';

import { createFrameDecoder, decodeJpegFrame } from '@/lib/browser-frame-decoder';
import {
  recordBrowserSessionDecodeCompleted,
  recordBrowserSessionDecodeFailed,
  recordBrowserSessionDecodeStarted,
  recordBrowserSessionDecodeSuperseded,
} from '@/lib/browser-session-diagnostics';
import { type BrowserSessionFramePayload, subscribeToFrames } from '@/lib/browser-session-frames';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

import { useStreamSettings } from './use-stream-settings';

/**
 * Renders the runner's JPEG frame stream onto a `<canvas>` sized to the frames,
 * which the runner sizes to this canvas on screen (see `useStreamSettings`). The
 * canvas is CSS-scaled to fill the box the parent sizes to the page viewport.
 *
 * The parent (`BrowserViewport`) positions the input overlay to match the
 * canvas's display bounds — see `BrowserViewport.tsx` for the click-handling
 * side.
 */
interface BrowserSessionCanvasProps {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
}

export function BrowserSessionCanvas({ canvasRef }: BrowserSessionCanvasProps) {
  const sessionId = useBrowserPanelStore((s) => s.sessionId);
  const sessionStatus = useBrowserPanelStore((s) => s.sessionStatus);
  useStreamSettings(canvasRef);

  useEffect(() => {
    if (!sessionId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // One frame decodes at a time; frames that arrive meanwhile are replaced by
    // the newest, so a slow decode never queues up stale frames (see the module).
    const decoder = createFrameDecoder<ImageBitmap, BrowserSessionFramePayload>({
      decode: decodeJpegFrame,
      draw: (bitmap) => {
        // The canvas holds the frame at its own size, which follows the panel
        // (`useStreamSettings`), not the page viewport: CSS scales it to fit,
        // and clicks map through the viewport size, not the canvas pixels.
        // Resizing clears the canvas, so only a new frame size does it.
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
        ctx.drawImage(bitmap, 0, 0);
      },
      onStarted: () => recordBrowserSessionDecodeStarted(sessionId),
      onCompleted: () => recordBrowserSessionDecodeCompleted(sessionId),
      onFailed: () => recordBrowserSessionDecodeFailed(sessionId),
      onSkipped: () => recordBrowserSessionDecodeSuperseded(sessionId),
    });
    const unsub = subscribeToFrames(sessionId, (frame) => decoder.push(frame));

    return () => {
      unsub();
      decoder.dispose();
    };
  }, [sessionId, canvasRef]);

  // The canvas fills its wrapper exactly (no own aspect-ratio / max-* sizing) so
  // its display rect matches the overlay's rect pixel-for-pixel — clicks scale
  // 1:1 to CDP coords without subpixel drift.
  return (
    <canvas
      ref={canvasRef}
      data-testid="browser-panel-canvas"
      data-session-status={sessionStatus}
      className="bg-background block h-full w-full [image-rendering:auto]"
    />
  );
}
