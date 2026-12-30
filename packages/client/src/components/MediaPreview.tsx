import { Download, FileQuestion } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';

import { ImageZoomControls } from '@/components/ImageZoomControls';
import { MediaLoadError } from '@/components/MediaLoadError';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/loading-state';
import { useImageZoomPan } from '@/hooks/use-image-zoom-pan';
import { useResettableState } from '@/hooks/use-resettable-state';
import { createClientLogger } from '@/lib/client-logger';
import { markdownProseClassName } from '@/lib/markdown-components';
import { detectMediaKind, type MediaKind } from '@/lib/media-preview';
import { cn } from '@/lib/utils';
import {
  EDITOR_FONT_SIZE_PX,
  PROSE_FONT_SIZE_PX,
  PROSE_LINE_HEIGHT_PX,
  useSettingsStore,
} from '@/stores/settings-store';

const log = createClientLogger('media-preview');

export interface MediaPreviewProps {
  /** URL to the media resource. */
  src: string;
  /** Filename used for display and extension-based type detection. */
  name?: string;
  /** Optional explicit MIME type. Takes priority over extension. */
  mime?: string;
  /** Optional inline text (skips fetching for text/markdown). */
  text?: string;
  /** Force a specific kind (overrides auto-detection). */
  kind?: MediaKind;
  className?: string;
  /** Called when the underlying resource fails to load. */
  onError?: (error: Error) => void;
}

export function MediaPreview({
  src,
  name,
  mime,
  text,
  kind: kindOverride,
  className,
  onError,
}: MediaPreviewProps) {
  const kind = useMemo(
    () => kindOverride ?? detectMediaKind(name, mime),
    [kindOverride, name, mime],
  );

  return (
    <div
      data-testid="media-preview"
      data-media-kind={kind}
      className={cn('flex w-full flex-col overflow-hidden rounded-lg border bg-card', className)}
    >
      <MediaBody kind={kind} src={src} name={name} text={text} onError={onError} />
    </div>
  );
}

function MediaBody({
  kind,
  src,
  name,
  text,
  onError,
}: {
  kind: MediaKind;
  src: string;
  name?: string;
  text?: string;
  onError?: (error: Error) => void;
}) {
  switch (kind) {
    case 'image':
      return <ImagePreview src={src} name={name} onError={onError} />;
    case 'audio':
      return <AudioPreview src={src} name={name} onError={onError} />;
    case 'video':
      return <VideoPreview src={src} name={name} onError={onError} />;
    case 'pdf':
      return <PdfPreview src={src} name={name} />;
    case 'markdown':
      return <MarkdownPreview src={src} text={text} onError={onError} />;
    case 'text':
      return <TextPreview src={src} text={text} onError={onError} />;
    default:
      return <UnknownPreview src={src} name={name} />;
  }
}

function ImagePreview({
  src,
  name,
  onError,
}: {
  src: string;
  name?: string;
  onError?: (error: Error) => void;
}) {
  const zoom = useImageZoomPan();
  const [failed, setFailed] = useResettableState(false, [src]);
  if (failed) return <MediaLoadError probeUrl={src} path={name} fill />;
  return (
    <div
      data-testid="media-preview-image"
      className="bg-muted/30 relative flex max-h-[70vh] min-h-[12rem] items-center justify-center overflow-hidden p-2"
    >
      <img
        {...zoom.imgProps}
        src={src}
        alt={name ?? 'preview'}
        loading="lazy"
        onError={() => {
          setFailed(true);
          onError?.(new Error(`Failed to load image: ${src}`));
        }}
        className={cn(
          'max-h-[66vh] max-w-full rounded object-contain select-none',
          zoom.zoomed ? (zoom.dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in',
          zoom.dragging ? '' : 'transition-transform duration-150',
        )}
      />
      <ImageZoomControls zoom={zoom} className="absolute bottom-3 left-1/2 -translate-x-1/2" />
    </div>
  );
}

function AudioPreview({
  src,
  name,
  onError,
}: {
  src: string;
  name?: string;
  onError?: (error: Error) => void;
}) {
  return (
    <div className="flex flex-col gap-2 p-3">
      {name && <div className="text-muted-foreground truncate text-sm">{name}</div>}
      <audio
        controls
        src={src}
        data-testid="media-preview-audio"
        onError={() => onError?.(new Error(`Failed to load audio: ${src}`))}
        className="w-full"
      >
        Your browser does not support the audio element.
      </audio>
    </div>
  );
}

function VideoPreview({
  src,
  name,
  onError,
}: {
  src: string;
  name?: string;
  onError?: (error: Error) => void;
}) {
  const [failed, setFailed] = useResettableState(false, [src]);
  if (failed) return <MediaLoadError probeUrl={src} path={name} fill />;
  return (
    <video
      controls
      src={src}
      data-testid="media-preview-video"
      onError={() => {
        setFailed(true);
        onError?.(new Error(`Failed to load video: ${src}`));
      }}
      className="bg-primary max-h-[70vh] w-full"
    >
      {name && <track kind="metadata" label={name} />}
      Your browser does not support the video element.
    </video>
  );
}

// pdf.js is large: download it only when a PDF is opened.
const PdfViewer = lazy(() => import('@/components/PdfViewer'));

function PdfPreview({ src, name }: { src: string; name?: string }) {
  return (
    <Suspense fallback={<LoadingState testId="media-preview-pdf-loading" />}>
      <PdfViewer src={src} name={name} />
    </Suspense>
  );
}

function useTextResource(src: string, inline?: string, onError?: (e: Error) => void) {
  // The last fetch that settled. Inline text needs no fetch, and a source is
  // loading until its own fetch settles; the previous text stays until then.
  const [fetched, setFetched] = useState<{ src: string; content: string | null } | null>(null);
  const content = inline ?? fetched?.content ?? null;
  const loading = inline === undefined && fetched?.src !== src;

  useEffect(() => {
    if (inline !== undefined) return;
    let cancelled = false;
    fetch(src)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      })
      .then((body) => {
        if (cancelled) return;
        setFetched({ src, content: body });
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        const err = cause instanceof Error ? cause : new Error(String(cause));
        log.error('Failed to fetch text resource', { src, error: err.message });
        setFetched((prev) => ({ src, content: prev?.content ?? null }));
        onError?.(err);
      });
    return () => {
      cancelled = true;
    };
  }, [src, inline, onError]);

  return { content, loading };
}

function MarkdownPreview({
  src,
  text,
  onError,
}: {
  src: string;
  text?: string;
  onError?: (error: Error) => void;
}) {
  const fontSize = useSettingsStore((s) => s.fontSize);
  const { content, loading } = useTextResource(src, text, onError);

  if (loading) return <PreviewSpinner />;
  if (content === null) return <PreviewError />;

  return (
    <div
      data-testid="media-preview-markdown"
      className={cn(
        markdownProseClassName,
        'p-4 text-[length:var(--media-preview-prose-font-size)] leading-[var(--media-preview-prose-line-height)]',
      )}
      style={{
        '--media-preview-prose-font-size': `${PROSE_FONT_SIZE_PX[fontSize]}px`,
        '--media-preview-prose-line-height': `${PROSE_LINE_HEIGHT_PX[fontSize]}px`,
      }}
    >
      {/* Security ME-9: rehypeSanitize is mandatory on every ReactMarkdown sink
       *  (MessageContent.tsx documents the policy). Without it, raw HTML in a
       *  previewed file would render — react-markdown defaults to escaping it,
       *  but the policy is explicit and any future plugin that enables raw
       *  HTML (rehype-raw) would silently turn this into an XSS sink.
       */}
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]}>
        {content}
      </ReactMarkdown>
    </div>
  );
}

function TextPreview({
  src,
  text,
  onError,
}: {
  src: string;
  text?: string;
  onError?: (error: Error) => void;
}) {
  const fontSize = useSettingsStore((s) => s.fontSize);
  const { content, loading } = useTextResource(src, text, onError);

  if (loading) return <PreviewSpinner />;
  if (content === null) return <PreviewError />;

  return (
    <pre
      data-testid="media-preview-text"
      className="mono-own-scale text-foreground m-0 max-h-[70vh] overflow-auto p-4 font-mono text-[length:var(--media-preview-text-font-size)] wrap-break-word whitespace-pre-wrap"
      style={{ '--media-preview-text-font-size': `${EDITOR_FONT_SIZE_PX[fontSize]}px` }}
    >
      {content}
    </pre>
  );
}

function UnknownPreview({ src, name }: { src: string; name?: string }) {
  return (
    <div
      data-testid="media-preview-unknown"
      className="flex flex-col items-center gap-3 p-6 text-center"
    >
      <FileQuestion className="icon-xl text-muted-foreground" />
      <div className="text-muted-foreground text-sm">
        No preview available{name ? ` for ${name}` : ''}.
      </div>
      <Button
        variant="outline"
        size="sm"
        data-testid="media-preview-download"
        render={<a href={src} download={name} target="_blank" rel="noreferrer" />}
      >
        <Download className="icon-sm" />
        Download
      </Button>
    </div>
  );
}

function PreviewSpinner() {
  return (
    <div className="px-6">
      <LoadingState fill={false} padding="md" testId="media-preview-loading" />
    </div>
  );
}

function PreviewError() {
  return <MediaLoadError reason="Failed to load preview." className="m-4" />;
}
