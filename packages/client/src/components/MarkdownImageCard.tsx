import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { useMemo, useState } from 'react';

import { ImageLightbox } from '@/components/ImageLightbox';
import { MediaLoadError } from '@/components/MediaLoadError';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useBoxZoomPan } from '@/hooks/use-box-zoom-pan';
import { cn } from '@/lib/utils';

/** Inline box height — mirrors the Mermaid diagram card so the two read alike. */

/** Derive a display filename from a local path or a web URL (drops any query). */
function fileNameOf(src: string): string {
  const clean = src.split(/[?#]/)[0];
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? clean : clean.slice(idx + 1);
}

export interface MarkdownImageCardProps {
  /** Resolved URL the `<img>` loads (proxied/signed for local, passthrough for web). */
  src: string;
  /** Original path/URL — used for the filename header, the lightbox, and error context. */
  originalSrc?: string;
  alt?: string;
  title?: string;
  /**
   * From `useResolvedMediaSrc`: on an `<img>` error, attempts a signed→proxied
   * fallback. Returns true when it recovered (retry), false for a real failure.
   */
  onMediaError: () => boolean;
}

/**
 * Chat image rendered with the same chrome as the inline Mermaid diagram: a
 * bordered card with a filename header and a hover toolbar (zoom %, zoom in/out,
 * 1:1 reset, expand). Pan/zoom happens inside the box; "expand" opens the
 * shared thread image lightbox for a full-screen view. On load failure it shows
 * the shared `MediaLoadError` instead of a broken-image glyph.
 */
export function MarkdownImageCard({
  src,
  originalSrc,
  alt,
  title,
  onMediaError,
}: MarkdownImageCardProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  // Retry cleanly when the resolved source changes (e.g. signed→proxied fallback).
  const failed = failedSrc === src;
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // The container ref is kept apart so reading the zoom state in render is not
  // taken for a ref read.
  const { containerRef: zoomContainerRef, ...pz } = useBoxZoomPan();

  const name = useMemo(() => (originalSrc ? fileNameOf(originalSrc) : ''), [originalSrc]);

  if (failed) {
    return (
      <div className="my-2 first:mt-0 last:mb-0">
        <MediaLoadError probeUrl={src} path={originalSrc} />
      </div>
    );
  }

  const zoomed = pz.scale > 1;

  return (
    <div
      className="group border-border bg-card relative my-2 overflow-hidden rounded border first:mt-0 last:mb-0"
      data-testid="markdown-image-card"
    >
      <ImageLightbox
        images={[{ src, alt: alt ?? (name || 'Image attachment') }]}
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
      />
      {name && (
        <div
          className="text-muted-foreground/80 border-border truncate border-b px-3 py-1.5 text-xs"
          data-testid="markdown-image-name"
        >
          {name}
        </div>
      )}
      <div className="relative">
        <div
          ref={zoomContainerRef}
          className={cn(
            'bg-muted/20 flex h-[360px] items-center justify-center overflow-hidden select-none',
            zoomed ? (pz.isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default',
          )}
          onPointerDown={pz.onPointerDown}
          onPointerMove={pz.onPointerMove}
          onPointerUp={pz.onPointerUp}
          onPointerCancel={pz.onPointerUp}
        >
          <button
            type="button"
            onClick={() => {
              if (!zoomed) setLightboxOpen(true);
            }}
            aria-label="Open image preview"
            className={cn(
              'max-h-full max-w-full origin-center border-0 bg-transparent p-0 [transform:translate(var(--markdown-image-pan-x),var(--markdown-image-pan-y))_scale(var(--markdown-image-scale))]',
              pz.isDragging ? '[transition:none]' : '[transition:transform_120ms]',
            )}
            style={{
              '--markdown-image-pan-x': `${pz.offset.x}px`,
              '--markdown-image-pan-y': `${pz.offset.y}px`,
              '--markdown-image-scale': pz.scale,
            }}
          >
            <img
              src={src}
              alt={alt ?? ''}
              title={title}
              loading="lazy"
              draggable={false}
              data-testid="markdown-image"
              onError={() => {
                if (!onMediaError()) setFailedSrc(src);
              }}
              className="max-h-full max-w-full object-contain"
            />
          </button>
        </div>

        {/* Outside the pan surface: zoomed in, that surface captures the pointer on
            press, and a captured press never clicks the button under it. */}
        <TooltipProvider>
          <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
            <div className="border-border bg-background/90 pointer-events-auto flex items-center gap-1 rounded-md border px-1 py-0.5 shadow-xs backdrop-blur-sm">
              <span
                className="text-muted-foreground px-1 text-xs"
                data-testid="markdown-image-zoom"
              >
                {Math.round(pz.scale * 100)}%
              </span>
              <TooltipIconButton
                variant="muted"
                size="icon-sm"
                onClick={() => pz.zoomBy(1 / 1.2)}
                tooltip="Zoom out"
                data-testid="markdown-image-zoom-out"
              >
                <ZoomOut className="icon-base" />
              </TooltipIconButton>
              <TooltipIconButton
                variant="muted"
                size="icon-sm"
                onClick={() => pz.zoomBy(1.2)}
                tooltip="Zoom in"
                data-testid="markdown-image-zoom-in"
              >
                <ZoomIn className="icon-base" />
              </TooltipIconButton>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="muted"
                    size="icon-sm"
                    onClick={pz.reset}
                    data-testid="markdown-image-zoom-reset"
                  >
                    <span className="text-xs">1:1</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Reset zoom</TooltipContent>
              </Tooltip>
              <TooltipIconButton
                variant="muted"
                size="icon-sm"
                onClick={() => setLightboxOpen(true)}
                tooltip="Expand"
                data-testid="markdown-image-expand"
              >
                <Maximize2 className="icon-base" />
              </TooltipIconButton>
            </div>
          </div>
        </TooltipProvider>
      </div>
    </div>
  );
}
