import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useBoxZoomPan } from '@/hooks/use-box-zoom-pan';
import { useIsMobile } from '@/hooks/use-mobile';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { copyImageToClipboard, downloadImage } from '@/lib/image-actions';
import { cn } from '@/lib/utils';

export interface ExpandedImageDialogContentProps {
  src: string;
  title?: string;
  alt?: string;
  /** Optional gallery counter label (e.g. `"2 / 5"`). */
  counterLabel?: string;
  onPrev?: () => void;
  onNext?: () => void;
  /** Reset pan/zoom when this key changes (e.g. switching gallery images). */
  resetKey?: string | number;
  dialogTestId?: string;
  canvasTestId?: string;
  imageTestId?: string;
  testIdPrefix?: string;
}

const ZOOM_STEP = 1.2;

function useCopyImageAction(src: string) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(async () => {
    const ok = await copyImageToClipboard(src);
    if (!ok) {
      toast.error('Could not copy image to clipboard');
      return;
    }
    setCopied(true);
    toast.success('Image copied to clipboard');
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 2000);
  }, [src]);

  return { copied, copy };
}

function useImageViewerShortcuts(actions: {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const onKeyDown = useStableCallback((e: KeyboardEvent) => {
    const handlers = new Map<string, (() => void) | undefined>([
      ['+', actions.zoomIn],
      ['=', actions.zoomIn],
      ['-', actions.zoomOut],
      ['_', actions.zoomOut],
      ['0', actions.reset],
      ['ArrowLeft', actions.onPrev],
      ['ArrowRight', actions.onNext],
    ]);
    handlers.get(e.key)?.();
  });

  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeyDown(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [onKeyDown]);
}

function ExpandedImageHeader({
  title,
  counterLabel,
  scale,
  copied,
  isFullscreen,
  testIdPrefix,
  onCopy,
  onDownload,
  onZoomOut,
  onZoomIn,
  onReset,
  onToggleFullscreen,
}: {
  title: string;
  counterLabel?: string;
  scale: number;
  copied: boolean;
  isFullscreen: boolean;
  testIdPrefix: string;
  onCopy: () => void;
  onDownload: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onReset: () => void;
  onToggleFullscreen: () => void;
}) {
  const isMobile = useIsMobile();
  const toolbar = (
    <div className="phone:w-full phone:justify-between flex items-center gap-1">
      <TooltipProvider>
        <TooltipIconButton
          variant="muted"
          size="icon-sm-touch"
          onClick={onCopy}
          tooltip={copied ? 'Copied!' : 'Copy image'}
          data-testid={`${testIdPrefix}-copy-image`}
        >
          {copied ? (
            <Check className="icon-base text-status-success" />
          ) : (
            <Copy className="icon-base" />
          )}
        </TooltipIconButton>
        <TooltipIconButton
          variant="muted"
          size="icon-sm-touch"
          onClick={onDownload}
          tooltip="Download image"
          data-testid={`${testIdPrefix}-download`}
        >
          <Download className="icon-base" />
        </TooltipIconButton>
        <div className="bg-border mx-1 h-4 w-px" />
        <span className="text-muted-foreground mr-1 text-xs" data-testid={`${testIdPrefix}-zoom`}>
          {Math.round(scale * 100)}%
        </span>
        <TooltipIconButton
          variant="muted"
          size="icon-sm-touch"
          onClick={onZoomOut}
          tooltip="Zoom out"
          data-testid={`${testIdPrefix}-zoom-out`}
        >
          <ZoomOut className="icon-base" />
        </TooltipIconButton>
        <TooltipIconButton
          variant="muted"
          size="icon-sm-touch"
          onClick={onZoomIn}
          tooltip="Zoom in"
          data-testid={`${testIdPrefix}-zoom-in`}
        >
          <ZoomIn className="icon-base" />
        </TooltipIconButton>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="muted"
              size="icon-sm-touch"
              onClick={onReset}
              data-testid={`${testIdPrefix}-zoom-reset`}
            >
              <span className="text-xs">1:1</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Reset zoom</TooltipContent>
        </Tooltip>
        <TooltipIconButton
          variant="muted"
          size="icon-sm-touch"
          onClick={onToggleFullscreen}
          tooltip={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          data-testid={`${testIdPrefix}-fullscreen`}
        >
          {isFullscreen ? <Minimize2 className="icon-base" /> : <Maximize2 className="icon-base" />}
        </TooltipIconButton>
      </TooltipProvider>
    </div>
  );

  return (
    <>
      <DialogHeader bordered>
        {/* A direct child: the header lays out its row, and the X in it, around the title. */}
        <DialogTitle size="sm" weight="medium" leading="snug" truncate>
          {title}
          {counterLabel && (
            <span className="text-muted-foreground ml-2 text-xs font-normal">{counterLabel}</span>
          )}
        </DialogTitle>
        <DialogDescription className="sr-only">Expanded image view</DialogDescription>
        {!isMobile && toolbar}
      </DialogHeader>
      {/* On a phone the title and finger-sized buttons do not fit in one row. */}
      {isMobile && <div className="border-border shrink-0 border-b px-2">{toolbar}</div>}
    </>
  );
}

function ExpandedImageCanvas({
  src,
  alt,
  canvasTestId,
  imageTestId,
  onPrev,
  onNext,
  pz,
  zoomContainerRef,
}: {
  src: string;
  alt: string;
  canvasTestId: string;
  imageTestId?: string;
  onPrev?: () => void;
  onNext?: () => void;
  pz: Omit<ReturnType<typeof useBoxZoomPan>, 'containerRef'>;
  zoomContainerRef: ReturnType<typeof useBoxZoomPan>['containerRef'];
}) {
  const cursorClass =
    pz.scale <= 1 ? 'cursor-default' : pz.isDragging ? 'cursor-grabbing' : 'cursor-grab';

  return (
    <div className="bg-background relative flex min-h-0 flex-1 items-center">
      <div
        ref={zoomContainerRef}
        className={cn(
          'absolute inset-0 flex items-center justify-center overflow-hidden select-none',
          cursorClass,
        )}
        onPointerDown={pz.onPointerDown}
        onPointerMove={pz.onPointerMove}
        onPointerUp={pz.onPointerUp}
        onPointerCancel={pz.onPointerUp}
        data-testid={canvasTestId}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          className={cn(
            'max-h-full max-w-full origin-center object-contain [transform:translate(var(--media-preview-pan-x),var(--media-preview-pan-y))_scale(var(--media-preview-scale))]',
            pz.isDragging ? '[transition:none]' : '[transition:transform_120ms]',
          )}
          style={{
            '--media-preview-pan-x': `${pz.offset.x}px`,
            '--media-preview-pan-y': `${pz.offset.y}px`,
            '--media-preview-scale': pz.scale,
          }}
          data-testid={imageTestId}
        />
      </div>

      {/* Beside the pan surface, not in it: zoomed in, that surface captures the
          pointer on press, and a captured press never clicks the button under it. */}
      {onPrev && (
        <Button
          variant="secondary"
          size="icon"
          aria-label="Previous image"
          onClick={onPrev}
          className="absolute left-3 z-10"
          data-testid="lightbox-prev"
        >
          <ChevronLeft className="icon-lg" />
        </Button>
      )}

      {onNext && (
        <Button
          variant="secondary"
          size="icon"
          aria-label="Next image"
          onClick={onNext}
          className="absolute right-3 z-10"
          data-testid="lightbox-next"
        >
          <ChevronRight className="icon-lg" />
        </Button>
      )}
    </div>
  );
}

function useExpandedImageState({
  src,
  title,
  resetKey,
  onPrev,
  onNext,
}: {
  src: string;
  title?: string;
  resetKey?: string | number;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const { copied, copy } = useCopyImageAction(src);
  const { containerRef: zoomContainerRef, ...pz } = useBoxZoomPan();
  const { reset, zoomBy } = pz;

  const [lastResetKey, setLastResetKey] = useState(resetKey);
  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    reset();
  }

  const zoomIn = useCallback(() => zoomBy(ZOOM_STEP), [zoomBy]);
  const zoomOut = useCallback(() => zoomBy(1 / ZOOM_STEP), [zoomBy]);
  const handleDownload = useCallback(() => void downloadImage(src, title), [src, title]);
  const toggleFullscreen = useCallback(() => setIsFullscreen((p) => !p), []);
  const handleCopy = useCallback(() => void copy(), [copy]);

  useImageViewerShortcuts({ zoomIn, zoomOut, reset, onPrev, onNext });

  return {
    isFullscreen,
    copied,
    pz,
    zoomContainerRef,
    zoomIn,
    zoomOut,
    reset,
    handleDownload,
    toggleFullscreen,
    handleCopy,
  };
}

/**
 * Mermaid-style expanded image dialog content:
 * - Header with title, optional gallery counter, Copy image, Download,
 *   Zoom %, Zoom out, Zoom in, 1:1 reset, Fullscreen toggle, and close button.
 * - Body with wheel-to-zoom at cursor and drag-to-pan via `useBoxZoomPan`.
 * - Keyboard shortcuts: `+`/`=` zoom in, `-`/`_` zoom out, `0` reset,
 *   and `ArrowLeft`/`ArrowRight` when `onPrev`/`onNext` are provided.
 */
export function ExpandedImageDialogContent({
  src,
  title = 'Image',
  alt,
  counterLabel,
  onPrev,
  onNext,
  resetKey,
  dialogTestId = 'media-preview-dialog',
  canvasTestId = 'media-preview-image',
  imageTestId,
  testIdPrefix = 'media-preview',
}: ExpandedImageDialogContentProps) {
  const state = useExpandedImageState({ src, title, resetKey, onPrev, onNext });

  return (
    <DialogContent
      flush
      fullscreen={state.isFullscreen}
      className={cn(
        !state.isFullscreen && 'h-[85vh] w-[90vw] max-w-5xl',
        'flex flex-col overflow-hidden',
      )}
      onOpenAutoFocus={(e) => e.preventDefault()}
      data-testid={dialogTestId}
    >
      <ExpandedImageHeader
        title={title}
        counterLabel={counterLabel}
        scale={state.pz.scale}
        copied={state.copied}
        isFullscreen={state.isFullscreen}
        testIdPrefix={testIdPrefix}
        onCopy={state.handleCopy}
        onDownload={state.handleDownload}
        onZoomOut={state.zoomOut}
        onZoomIn={state.zoomIn}
        onReset={state.reset}
        onToggleFullscreen={state.toggleFullscreen}
      />

      <ExpandedImageCanvas
        src={src}
        alt={alt ?? title}
        canvasTestId={canvasTestId}
        imageTestId={imageTestId}
        onPrev={onPrev}
        onNext={onNext}
        pz={state.pz}
        zoomContainerRef={state.zoomContainerRef}
      />
    </DialogContent>
  );
}
