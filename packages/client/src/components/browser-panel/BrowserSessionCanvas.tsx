import { useEffect } from 'react';

import { createFrameDecoder, decodeJpegBase64 } from '@/lib/browser-frame-decoder';
import {
  recordBrowserSessionDecodeCompleted,
  recordBrowserSessionDecodeFailed,
  recordBrowserSessionDecodeStarted,
  recordBrowserSessionDecodeSuperseded,
} from '@/lib/browser-session-diagnostics';
import { subscribeToFrames } from '@/lib/browser-session-frames';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

/**
 * Renders the runner's JPEG frame stream onto a `<canvas>` sized to the CDP
 * viewport (1920×1080). The canvas is CSS-scaled to fit its container while
 * preserving 16:9 aspect ratio (letterboxed if the panel is taller than 16:9).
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
  const viewport = useBrowserPanelStore((s) => s.viewport);

  useEffect(() => {
    if (!sessionId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = viewport.width;
    canvas.height = viewport.height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // One frame decodes at a time; frames that arrive meanwhile are replaced by
    // the newest, so a slow decode never queues up stale frames (see the module).
    const decoder = createFrameDecoder({
      decode: decodeJpegBase64,
      draw: (bitmap) => ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height),
      onStarted: () => recordBrowserSessionDecodeStarted(sessionId),
      onCompleted: () => recordBrowserSessionDecodeCompleted(sessionId),
      onFailed: () => recordBrowserSessionDecodeFailed(sessionId),
      onSkipped: () => recordBrowserSessionDecodeSuperseded(sessionId),
    });
    const unsub = subscribeToFrames(sessionId, (base64) => decoder.push(base64));

    return () => {
      unsub();
      decoder.dispose();
    };
  }, [sessionId, canvasRef, viewport.width, viewport.height]);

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
