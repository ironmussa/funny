import type {
  TestActionBoundingBox,
  TestNetworkEntry,
  WSTestConsoleData,
  WSTestActionData,
  WSTestErrorData,
} from '@funny/shared';
import {
  Monitor,
  ChevronLeft,
  ChevronRight,
  Play,
  Square,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ActionList } from '@/components/test-runner/ActionList';
import { ActionTimeline } from '@/components/test-runner/ActionTimeline';
import { TestDetailTabs } from '@/components/test-runner/TestDetailTabs';
import { LoadingState } from '@/components/ui/loading-state';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { createFrameDecoder, decodeJpegBase64 } from '@/lib/browser-frame-decoder';
import { cn } from '@/lib/utils';
import { useTestStore } from '@/stores/test-store';

const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

// CDP screencast viewport dimensions (must match chrome-session.ts config)
const CDP_VIEWPORT_WIDTH = 1280;
const CDP_VIEWPORT_HEIGHT = 720;

// Module-level frame ref to avoid re-renders on each frame
let latestFrameData: string | null = null;

/** Render a frame onto the canvas (called from WS handler). */
export function renderFrame(data: string) {
  latestFrameData = data;
  // Custom event to notify the component
  window.dispatchEvent(new CustomEvent('test:frame'));
}

/** Draw a highlight rectangle on the canvas for the targeted element. */
function drawHighlightOverlay(canvas: HTMLCanvasElement, bbox: TestActionBoundingBox) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Scale from viewport coords to canvas pixel coords
  const scaleX = canvas.width / CDP_VIEWPORT_WIDTH;
  const scaleY = canvas.height / CDP_VIEWPORT_HEIGHT;

  const x = bbox.x * scaleX;
  const y = bbox.y * scaleY;
  const w = bbox.width * scaleX;
  const h = bbox.height * scaleY;

  // Pink/magenta highlight (matches Playwright UI style)
  ctx.strokeStyle = 'rgba(232, 68, 133, 0.9)';
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);

  ctx.fillStyle = 'rgba(232, 68, 133, 0.12)';
  ctx.fillRect(x, y, w, h);
}

/** Find the frame with timestamp closest to the target. */
function findNearestFrame(
  frames: Array<{ data: string; timestamp: number }>,
  targetTimestamp: number,
): { data: string; timestamp: number } | null {
  if (frames.length === 0) return null;
  let best = frames[0];
  let bestDist = Math.abs(best.timestamp - targetTimestamp);
  for (let i = 1; i < frames.length; i++) {
    const dist = Math.abs(frames[i].timestamp - targetTimestamp);
    if (dist < bestDist) {
      best = frames[i];
      bestDist = dist;
    }
  }
  return best;
}

/** Draw a base64 JPEG frame on the canvas, optionally with a highlight overlay. */
function drawFrameOnCanvas(
  canvas: HTMLCanvasElement,
  frameData: string,
  bbox?: TestActionBoundingBox,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const img = new Image();
  img.onload = () => {
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    if (bbox) drawHighlightOverlay(canvas, bbox);
  };
  img.src = `data:image/jpeg;base64,${frameData}`;
}

function viewingHistoricalAction(): boolean {
  const store = useTestStore.getState();
  const idx = store.hoveredActionIndex >= 0 ? store.hoveredActionIndex : store.selectedActionIndex;
  return idx >= 0;
}

/** Draws live frames on the canvas, or the frame of the hovered/selected action. */
function useBrowserCanvasFrames(
  activeIndex: number,
  actions: WSTestActionData[],
  frameHistory: Array<{ data: string; timestamp: number }>,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Listen for live frame events — only render if not viewing historical
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // One frame decodes at a time and only the newest waits (see the module).
    const decoder = createFrameDecoder({
      decode: decodeJpegBase64,
      draw: (bitmap) => {
        // A hover may have started while the frame decoded: the historical frame wins.
        if (viewingHistoricalAction()) return;
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        ctx.drawImage(bitmap, 0, 0);
        useTestStore.getState().setStreaming(true);
      },
    });
    const handleFrame = () => {
      // Skip live frame rendering when viewing a historical action
      if (viewingHistoricalAction() || !latestFrameData) return;
      decoder.push(latestFrameData);
    };

    window.addEventListener('test:frame', handleFrame);
    return () => {
      window.removeEventListener('test:frame', handleFrame);
      decoder.dispose();
    };
  }, []);

  // When hovering/selecting an action, show the historical frame + highlight
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || activeIndex < 0) return;

    const action = actions[activeIndex];
    if (!action) return;

    // Find the nearest frame by timestamp
    const targetTs = action.frameTimestamp ?? action.startTime / 1000;
    const frame = findNearestFrame(frameHistory, targetTs);

    if (frame) {
      drawFrameOnCanvas(canvas, frame.data, action.boundingBox);
    } else if (latestFrameData && action.boundingBox) {
      // No historical frame — draw overlay on current frame
      drawFrameOnCanvas(canvas, latestFrameData, action.boundingBox);
    }
  }, [activeIndex, actions, frameHistory]);

  // When deselecting (going back to live), redraw the latest live frame
  useEffect(() => {
    if (activeIndex >= 0) return; // still viewing historical
    const canvas = canvasRef.current;
    if (!canvas || !latestFrameData) return;
    drawFrameOnCanvas(canvas, latestFrameData);
  }, [activeIndex]);

  return canvasRef;
}

interface OutputLine {
  line: string;
  stream: 'stdout' | 'stderr';
  timestamp: number;
}

interface BrowserPreviewProps {
  isRunning: boolean;
  isStreaming: boolean;
  outputLines: OutputLine[];
  consoleEntries: WSTestConsoleData[];
  networkEntries: TestNetworkEntry[];
  errorEntries: WSTestErrorData[];
  activeFile: string | null;
  projectPath: string | undefined;
  onStop?: () => void;
}

/** The screencast canvas, zoomed around its center by `--browser-preview-zoom`. */
const PREVIEW_CANVAS_CLASSES =
  'max-h-full max-w-full origin-center [transform:scale(var(--browser-preview-zoom))] object-contain';

export function BrowserPreview({
  isRunning,
  isStreaming,
  outputLines,
  consoleEntries,
  networkEntries,
  errorEntries,
  activeFile,
  projectPath,
  onStop,
}: BrowserPreviewProps) {
  const [zoom, setZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const browserContainerRef = useRef<HTMLDivElement>(null);

  // Action state from store
  const actions = useTestStore((s) => s.actions);
  const hoveredActionIndex = useTestStore((s) => s.hoveredActionIndex);
  const selectedActionIndex = useTestStore((s) => s.selectedActionIndex);
  const frameHistory = useTestStore((s) => s.frameHistory);
  const setHoveredActionIndex = useTestStore((s) => s.setHoveredActionIndex);
  const setSelectedActionIndex = useTestStore((s) => s.setSelectedActionIndex);

  const hasActions = actions.length > 0;
  const activeIndex = hoveredActionIndex >= 0 ? hoveredActionIndex : selectedActionIndex;
  const isViewingHistorical = activeIndex >= 0;

  const zoomIn = useCallback(() => {
    setZoom((z) => {
      const idx = ZOOM_LEVELS.findIndex((level) => level === z);
      return idx < ZOOM_LEVELS.length - 1 ? ZOOM_LEVELS[idx + 1] : z;
    });
  }, []);

  const zoomOut = useCallback(() => {
    setZoom((z) => {
      const idx = ZOOM_LEVELS.findIndex((level) => level === z);
      return idx > 0 ? ZOOM_LEVELS[idx - 1] : z;
    });
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!browserContainerRef.current) return;
    if (!document.fullscreenElement) {
      browserContainerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  }, []);

  // Navigate to previous action
  const prevAction = useCallback(() => {
    const current = selectedActionIndex >= 0 ? selectedActionIndex : actions.length;
    if (current > 0) setSelectedActionIndex(current - 1);
  }, [selectedActionIndex, actions.length, setSelectedActionIndex]);

  // Navigate to next action
  const nextAction = useCallback(() => {
    const current = selectedActionIndex;
    if (current < actions.length - 1) {
      setSelectedActionIndex(current + 1);
    } else {
      // Deselect to go back to live
      setSelectedActionIndex(-1);
    }
  }, [selectedActionIndex, actions.length, setSelectedActionIndex]);

  // Sync fullscreen state on exit via Esc
  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  const canvasRef = useBrowserCanvasFrames(activeIndex, actions, frameHistory);

  return (
    <div ref={browserContainerRef} className="flex h-full flex-col overflow-hidden">
      {/* Browser toolbar */}
      <div className="bg-muted/30 flex items-center justify-between border-b px-2 py-1">
        {/* Left: action navigation */}
        <div className="flex items-center gap-1">
          <TooltipIconButton
            data-testid="browser-prev-action"
            tooltip="Previous action"
            disabled={!hasActions}
            size="icon-sm"
            onClick={prevAction}
          >
            <ChevronLeft className="icon-base" />
          </TooltipIconButton>
          {isRunning ? (
            <TooltipIconButton
              variant="ghost-destructive"
              data-testid="browser-stop"
              tooltip="Stop"
              size="icon-sm"
              onClick={onStop}
            >
              <Square className="icon-base fill-current" />
            </TooltipIconButton>
          ) : (
            <TooltipIconButton
              data-testid="browser-play"
              tooltip="Play"
              disabled={!isStreaming}
              size="icon-sm"
            >
              <Play className="icon-base" />
            </TooltipIconButton>
          )}
          <TooltipIconButton
            data-testid="browser-next-action"
            tooltip="Next action"
            disabled={!hasActions}
            size="icon-sm"
            onClick={nextAction}
          >
            <ChevronRight className="icon-base" />
          </TooltipIconButton>

          {/* Action counter */}
          {hasActions && (
            <span className="text-muted-foreground text-2xs ml-1 tabular-nums">
              {activeIndex >= 0 ? activeIndex + 1 : '-'} / {actions.length}
            </span>
          )}

          {/* Live indicator */}
          {isViewingHistorical && (
            <button
              className="bg-muted text-muted-foreground hover:bg-muted/80 text-2xs ml-2 rounded px-1.5 py-0.5 font-medium"
              onClick={() => {
                setSelectedActionIndex(-1);
                setHoveredActionIndex(-1);
              }}
              data-testid="browser-go-live"
            >
              Go Live
            </button>
          )}
        </div>

        {/* Right: zoom controls */}
        <div className="flex items-center gap-0.5">
          <TooltipIconButton
            data-testid="browser-zoom-out"
            tooltip="Zoom out"
            size="icon-sm"
            disabled={zoom <= ZOOM_LEVELS[0]}
            onClick={zoomOut}
          >
            <ZoomOut className="icon-base" />
          </TooltipIconButton>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                data-testid="browser-zoom-level"
                className="text-muted-foreground hover:bg-muted min-w-[32px] rounded px-1 text-center text-xs tabular-nums"
                onClick={() => setZoom(1)}
                aria-label="Reset zoom"
              >
                {zoom === 1 ? '1x' : `${zoom}x`}
              </button>
            </TooltipTrigger>
            <TooltipContent>Reset zoom</TooltipContent>
          </Tooltip>
          <TooltipIconButton
            data-testid="browser-zoom-in"
            tooltip="Zoom in"
            size="icon-sm"
            disabled={zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]}
            onClick={zoomIn}
          >
            <ZoomIn className="icon-base" />
          </TooltipIconButton>
          <TooltipIconButton
            data-testid="browser-fullscreen"
            tooltip={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            size="icon-sm"
            onClick={toggleFullscreen}
          >
            <Maximize2 className="icon-base" />
          </TooltipIconButton>
        </div>
      </div>

      {/* Timeline */}
      {hasActions && (
        <ActionTimeline
          actions={actions}
          hoveredIndex={hoveredActionIndex}
          selectedIndex={selectedActionIndex}
          onHover={setHoveredActionIndex}
          onSelect={setSelectedActionIndex}
        />
      )}

      {/* Action sidebar + Browser canvas */}
      <div className="flex min-h-0 flex-2 border-b">
        {/* Action sidebar (appears when actions exist) */}
        {hasActions && (
          <div className="w-[220px] shrink-0 overflow-hidden border-r">
            <ActionList
              actions={actions}
              hoveredIndex={hoveredActionIndex}
              selectedIndex={selectedActionIndex}
              onHover={setHoveredActionIndex}
              onSelect={setSelectedActionIndex}
            />
          </div>
        )}

        {/* Canvas area */}
        <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-auto bg-black/5">
          {!isRunning && !isStreaming ? (
            <div className="text-muted-foreground flex flex-col items-center gap-2">
              <Monitor className="size-8" />
              <span className="text-sm">No test running</span>
            </div>
          ) : isRunning && !isStreaming ? (
            <LoadingState
              fill={false}
              testId="browser-preview-connecting"
              label="Connecting to browser…"
            />
          ) : null}
          <canvas
            ref={canvasRef}
            className={cn(PREVIEW_CANVAS_CLASSES, !isStreaming && 'hidden')}
            style={{ '--browser-preview-zoom': `${zoom}` }}
          />
        </div>
      </div>

      {/* Detail tabs (Log, Console, Network, Errors, etc.) */}
      <div className="bg-background min-h-0 flex-2">
        <TestDetailTabs
          outputLines={outputLines}
          consoleEntries={consoleEntries}
          networkEntries={networkEntries}
          errorEntries={errorEntries}
          actions={actions}
          activeFile={activeFile}
          projectPath={projectPath}
        />
      </div>
    </div>
  );
}
