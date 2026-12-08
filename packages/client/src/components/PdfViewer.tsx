import { Download, Maximize2, Minimize2, Minus, Plus } from 'lucide-react';
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
// oxlint-disable-next-line import/default -- Vite's `?url` makes the file's URL the default export
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { MediaLoadError } from '@/components/MediaLoadError';
import { Button, buttonVariants } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/loading-state';
import { createClientLogger } from '@/lib/client-logger';
import { cn } from '@/lib/utils';

/**
 * funny's own PDF viewer: pdf.js draws each page on a canvas inside the app,
 * so a PDF shows the same in every browser and never depends on the browser's
 * built-in viewer (which Chrome refuses to run in a sandboxed iframe).
 * Lazy-loaded by `MediaPreview`, so pdf.js is only downloaded for a PDF.
 */

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const log = createClientLogger('pdf-viewer');

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const DEFAULT_ZOOM_INDEX = ZOOM_STEPS.indexOf(1);
/** Pages within this distance of the viewport are drawn ahead of scrolling. */
const RENDER_AHEAD_MARGIN = '800px 0px';
/** Horizontal room left around a page at 100%. */
const PAGE_GUTTER_PX = 32;
/** Height / width of a US Letter page, until the real page has been measured. */
const FALLBACK_PAGE_RATIO = 11 / 8.5;

type LoadedPdf =
  | { src: string; doc: PDFDocumentProxy; error?: undefined }
  | { src: string; doc?: undefined; error: Error };

function usePdfDocument(src: string) {
  const [loaded, setLoaded] = useState<LoadedPdf | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let task: PDFDocumentLoadingTask | null = null;
    fetch(src, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load PDF (HTTP ${res.status})`);
        return res.arrayBuffer();
      })
      .then((buffer) => {
        if (controller.signal.aborted) return null;
        // No XFA forms: the file comes from an agent's workspace and is parsed
        // in the app's own origin.
        task = getDocument({ data: new Uint8Array(buffer), enableXfa: false });
        return task.promise;
      })
      .then((doc) => {
        if (doc && !controller.signal.aborted) setLoaded({ src, doc });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        const err = cause instanceof Error ? cause : new Error(String(cause));
        log.warn('PDF failed to load', { src, error: err.message });
        setLoaded({ src, error: err });
      });
    return () => {
      controller.abort();
      // Destroying the loading task also destroys its document and worker.
      void task?.destroy();
    };
  }, [src]);

  const current = loaded?.src === src ? loaded : null;
  return { doc: current?.doc, error: current?.error, loading: !current };
}

/** Width of the element, kept current as it resizes. */
function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** True once the element has come near the viewport (stays true after). */
function useNearViewport(ref: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>) {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (near || !el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { root: root.current, rootMargin: RENDER_AHEAD_MARGIN },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near, ref, root]);
  return near;
}

/**
 * Browser full screen for the element: whether it is the full-screen element
 * now, and a toggle. Escape (handled by the browser) leaves it too.
 */
function useFullscreen(ref: RefObject<HTMLElement | null>) {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [ref]);
  const toggle = () => {
    const el = ref.current;
    if (!el) return;
    const request =
      document.fullscreenElement === el ? document.exitFullscreen() : el.requestFullscreen();
    request.catch((cause: unknown) => {
      log.warn('PDF full screen toggle failed', {
        error: cause instanceof Error ? cause.message : String(cause),
      });
    });
  };
  const supported = typeof document !== 'undefined' && document.fullscreenEnabled !== false;
  return { fullscreen, toggle, supported };
}

function PdfPage({
  doc,
  pageNumber,
  width,
  scrollRef,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  /** CSS pixel width the page is drawn at. */
  width: number;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const near = useNearViewport(wrapperRef, scrollRef);
  const [ratio, setRatio] = useState(FALLBACK_PAGE_RATIO);

  useEffect(() => {
    if (!near || width <= 0) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    doc
      .getPage(pageNumber)
      .then((page) => {
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: width / base.width });
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        setRatio(base.height / base.width);
        task = page.render({
          canvas,
          viewport,
          transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
        });
        return task.promise;
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        if (cause instanceof Error && cause.name === 'RenderingCancelledException') return;
        log.warn('PDF page failed to render', {
          pageNumber,
          error: cause instanceof Error ? cause.message : String(cause),
        });
      });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, near, pageNumber, width]);

  return (
    <div
      ref={wrapperRef}
      data-testid={`pdf-viewer-page-${pageNumber}`}
      className="bg-muted mx-auto h-[var(--pdf-page-height)] w-[var(--pdf-page-width)] shrink-0 shadow-md"
      style={{ '--pdf-page-width': `${width}px`, '--pdf-page-height': `${width * ratio}px` }}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}

export default function PdfViewer({ src, name }: { src: string; name?: string }) {
  const { t } = useTranslation();
  const { doc, error, loading } = usePdfDocument(src);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { fullscreen, toggle: toggleFullscreen, supported: canFullscreen } = useFullscreen(rootRef);
  const containerWidth = useElementWidth(scrollRef);
  const [zoomIndex, setZoomIndex] = useState(DEFAULT_ZOOM_INDEX);
  const zoom = ZOOM_STEPS[zoomIndex];
  const pageWidth = Math.max(0, containerWidth - PAGE_GUTTER_PX) * zoom;

  if (error) return <MediaLoadError probeUrl={src} path={name} fill />;

  return (
    <div
      ref={rootRef}
      data-testid="media-preview-pdf"
      className={cn('flex flex-col', fullscreen ? 'bg-background h-screen w-screen' : 'h-[70vh]')}
    >
      <div className="flex items-center gap-1 border-b px-2 py-1">
        <span className="text-muted-foreground text-xs" data-testid="pdf-viewer-page-count">
          {doc
            ? t('mediaPreview.pdfPages', {
                count: doc.numPages,
                defaultValue: '{{count}} pages',
              })
            : ''}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
            disabled={zoomIndex === 0}
            aria-label={t('mediaPreview.zoomOut', 'Zoom out')}
            data-testid="pdf-viewer-zoom-out"
          >
            <Minus className="icon-xs" />
          </Button>
          <span className="text-muted-foreground w-10 text-center text-xs tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))}
            disabled={zoomIndex === ZOOM_STEPS.length - 1}
            aria-label={t('mediaPreview.zoomIn', 'Zoom in')}
            data-testid="pdf-viewer-zoom-in"
          >
            <Plus className="icon-xs" />
          </Button>
          <a
            href={src}
            download={name}
            aria-label={t('mediaPreview.download', 'Download')}
            className={buttonVariants({ variant: 'ghost', size: 'icon-xs' })}
            data-testid="pdf-viewer-download"
          >
            <Download className="icon-xs" />
          </a>
          {canFullscreen && (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={toggleFullscreen}
              aria-label={
                fullscreen
                  ? t('mediaPreview.exitFullscreen', 'Exit full screen')
                  : t('mediaPreview.fullscreen', 'Full screen')
              }
              aria-pressed={fullscreen}
              data-testid="pdf-viewer-fullscreen"
            >
              {fullscreen ? <Minimize2 className="icon-xs" /> : <Maximize2 className="icon-xs" />}
            </Button>
          )}
        </div>
      </div>
      <div ref={scrollRef} className="bg-muted/30 min-h-0 flex-1 overflow-auto">
        {loading ? (
          <LoadingState testId="pdf-viewer-loading" label={t('mediaPreview.loading', 'Loading…')} />
        ) : (
          doc &&
          pageWidth > 0 && (
            <div className="flex w-max min-w-full flex-col gap-4 p-4">
              {Array.from({ length: doc.numPages }, (_, i) => (
                <PdfPage
                  key={i + 1}
                  doc={doc}
                  pageNumber={i + 1}
                  width={pageWidth}
                  scrollRef={scrollRef}
                />
              ))}
            </div>
          )
        )}
      </div>
    </div>
  );
}
