import { Check, Copy } from 'lucide-react';
import { lazy, Suspense, useState, useEffect } from 'react';
import remarkGfm from 'remark-gfm';

import { MarkdownImageCard } from '@/components/MarkdownImageCard';
import { Checkbox } from '@/components/ui/checkbox';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { ensureHighlight, getFileExtension, highlightCode } from '@/hooks/use-highlight';
import { prettyJsonFence } from '@/lib/pretty-json';
import { isExternalUrl, resolveImageSrc } from '@/lib/raw-file-src';
import { useResolvedMediaSrc } from '@/lib/use-direct-media';
import { getVisualizerForFence, getVisualizerForFileExt } from '@/lib/visualizer-registry';

import { cn } from './utils';

export const remarkPlugins = [remarkGfm];

/**
 * Canonical wrapper class for EVERY markdown sink in the app.
 *
 * The actual styling lives in the hand-written `.prose` rules in `globals.css`
 * (themed via CSS variables — `@tailwindcss/typography` is NOT installed, so
 * `prose-sm` / `prose-xs` / `dark:prose-invert` / `prose-*:` modifiers are
 * no-ops). Use this constant instead of re-typing `prose ...` strings so every
 * markdown surface renders identically; layer genuine per-site extras (padding,
 * border, background, overflow) on top via `cn(markdownProseClassName, '...')`.
 */
export const markdownProseClassName = 'prose max-w-none';

const MARKDOWN_LANGS = new Set(['markdown', 'md']);

// Extensions a native <img> renders directly. Kept in sync with the image
// visualizer's `fileExtensions` in `visualizers/builtin.tsx`. Local images stay
// on the <img>+lightbox path below instead of deferring to the binary visualizer.
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico']);

/**
 * Heuristic: does this text look like markdown content rather than code?
 * Checks for headings, bold/italic, and bullet/numbered lists.
 */
function looksLikeMarkdown(text: string): boolean {
  const lines = text.split('\n');
  let markdownSignals = 0;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (/^#{1,6}\s/.test(trimmed)) markdownSignals++; // headings
    if (/\*\*[^*]+\*\*/.test(trimmed)) markdownSignals++; // bold
    if (/^[-*]\s/.test(trimmed)) markdownSignals++; // unordered list
    if (/^\d+\.\s/.test(trimmed)) markdownSignals++; // ordered list
  }
  return markdownSignals >= 3;
}

// Lazy-loaded nested markdown renderer for ```markdown code blocks.
// Security ME-9: rehypeSanitize is mandatory on every ReactMarkdown sink
// (see MessageContent.tsx). Lazy-loaded alongside the markdown package so
// the bundle cost is shared.
const LazyNestedMarkdown = lazy(() =>
  Promise.all([import('react-markdown'), import('rehype-sanitize')]).then(
    ([{ default: ReactMarkdown }, { default: rehypeSanitize }]) => ({
      default: function NestedMarkdown({ content }: { content: string }) {
        return (
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={[rehypeSanitize]}
            components={baseMarkdownComponents}
          >
            {content}
          </ReactMarkdown>
        );
      },
    }),
  ),
);

function CopyButton({ text }: { text: string }) {
  const [copied, copy] = useCopyToClipboard();

  return (
    <button
      type="button"
      data-testid="code-block-copy"
      onClick={() => copy(text)}
      className="text-muted-foreground hover:bg-background/50 hover:text-foreground absolute top-2 right-2 rounded p-1 opacity-0 transition-opacity group-hover/codeblock:opacity-100"
      aria-label="Copy code"
    >
      {copied ? (
        <Check className="icon-base copy-feedback-icon text-status-success" />
      ) : (
        <Copy className="icon-base copy-feedback-icon" />
      )}
    </button>
  );
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function extractText(node: any): string {
  if (isString(node)) return node;
  if (!node) return '';
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node.props?.children) return extractText(node.props.children);
  return '';
}

function HighlightedCode({ code, language }: { code: string; language: string }) {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    ensureHighlight(code, language).then(() => {
      if (!cancelled) {
        setHtml(highlightCode(code, language));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [code, language]);

  if (html) {
    return (
      <code
        className="hljs block font-mono text-[length:var(--code-font-size)] leading-relaxed"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  return (
    <code
      className={cn('block bg-muted p-2 rounded text-[length:var(--code-font-size)] font-mono')}
    >
      {code}
    </code>
  );
}

/**
 * Inline markdown image. Web/data URLs render directly; a local file path the
 * agent emitted (e.g. `![shot](/abs/out.png)`) is routed through the runner's
 * `/api/files/raw` endpoint so the browser can load it. `rehypeSanitize` keeps a
 * protocol-less absolute path (it has no scheme) but strips `data:` — consistent
 * with the app's markdown security policy.
 *
 * This is a thin dispatcher: a local NON-image file claimed by a binary
 * visualizer (e.g. a `.mp4` → the video renderer) is rendered through that
 * visualizer inline; everything else (an image, local or web) goes to
 * `MarkdownImageCard`, which adds the Mermaid-style chrome — a bordered card
 * with a filename header and a hover toolbar (zoom %, in/out, 1:1, expand).
 */
export function MarkdownImage({
  src,
  alt,
  title,
  width,
  height,
}: {
  src?: string;
  alt?: string;
  title?: string;
  width?: number | string;
  height?: number | string;
}) {
  // Proxied `/api/files/raw` URL immediately, upgraded to a signed direct-runner
  // URL (transport C) when the runner supports it. Falls back silently otherwise.
  const { src: resolved, onError: onMediaError } = useResolvedMediaSrc(src);
  if (!resolved) return null;
  // An HTML <img> the author sized itself (CodeRabbit's 16px severity icons in
  // PR comments) is inline content, not a picture to inspect: keep its size
  // instead of blowing it up into the 360px zoomable card.
  if (width !== undefined || height !== undefined) {
    return (
      <img
        src={resolved}
        alt={alt ?? ''}
        title={title}
        width={width}
        height={height}
        className="inline-block align-middle"
        data-testid="markdown-inline-image"
      />
    );
  }
  const isLocal = !!src && !isExternalUrl(src);
  if (isLocal && !IMAGE_EXTS.has(getFileExtension(src).toLowerCase())) {
    const viz = getVisualizerForFileExt(getFileExtension(src));
    if (viz?.contributes.binary) {
      const Visualizer = viz.Component;
      // A visualizer that fetch()es its bytes gets the same-origin proxied URL:
      // the signed direct-runner URL is cross-origin and its fetch fails.
      const vizSrc = viz.contributes.fetchesSrc ? resolveImageSrc(src) : resolved;
      return (
        <div className="my-2" data-testid="markdown-binary-visualizer">
          <Visualizer source="" src={vizSrc} />
        </div>
      );
    }
  }
  return (
    <MarkdownImageCard
      src={resolved}
      originalSrc={src}
      alt={alt}
      title={title}
      onMediaError={onMediaError}
    />
  );
}

export const baseMarkdownComponents = {
  img: ({ src, alt, title, width, height }: any) => (
    <MarkdownImage src={src} alt={alt} title={title} width={width} height={height} />
  ),
  table: ({ children }: any) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
  // GFM task lists: render the native <input type="checkbox"> as a shadcn Checkbox.
  input: ({ type, checked, disabled, ...props }: any) => {
    if (type === 'checkbox') {
      return (
        <Checkbox
          checked={!!checked}
          disabled={disabled ?? true}
          // Task-list checkboxes are always read-only: the stock disabled look.
          className="relative top-[2px] mr-1 inline-flex align-baseline"
          {...props}
        />
      );
    }
    return <input type={type} checked={checked} disabled={disabled} {...props} />;
  },
  // Drop the list marker on task-list items so the Checkbox stands alone.
  li: ({ className, children, ...props }: any) => {
    const isTask = isString(className) && className.includes('task-list-item');
    return (
      <li className={cn(className, isTask && 'list-none')} {...props}>
        {children}
      </li>
    );
  },
  code: ({ className, children, ...props }: any) => {
    const isBlock = className?.startsWith('language-');
    if (isBlock) {
      const language = className.replace('language-', '');
      // Markdown and visualizer blocks are rendered by the pre handler — just
      // pass children through so the pre handler gets the raw source.
      if (MARKDOWN_LANGS.has(language) || getVisualizerForFence(language)) return <>{children}</>;
      const code = extractText(children).replace(/\n$/, '');
      return <HighlightedCode code={code} language={language} />;
    }
    // Code block without language — don't apply inline code background
    const text = extractText(children);
    if (text.includes('\n')) {
      return (
        <code
          className="block font-mono text-[length:var(--code-font-size)] leading-relaxed"
          {...props}
        >
          {children}
        </code>
      );
    }
    return (
      <code
        className="bg-muted-foreground/20 text-foreground rounded [box-decoration-break:clone] px-1 py-0.5 font-mono text-xs [-webkit-box-decoration-break:clone] in-[a]:text-inherit"
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ children }: any) => {
    const text = extractText(children).replace(/\n$/, '');
    const langClass = children?.props?.className;
    const language = langClass?.startsWith('language-') ? langClass.replace('language-', '') : null;

    // Visualizer blocks (mermaid, installed extensions): render inside a card
    // with a language header. Dispatched through the visualizer registry.
    const visualizer = language ? getVisualizerForFence(language) : undefined;
    if (visualizer) {
      const Visualizer = visualizer.Component;
      return (
        <div className="my-2">
          <div className="bg-muted overflow-x-auto rounded p-2">
            <div className="text-muted-foreground/80 text-2xs mb-1 tracking-wider uppercase select-none">
              {language}
            </div>
            <Visualizer source={text} />
          </div>
        </div>
      );
    }

    const isMarkdown =
      (language && MARKDOWN_LANGS.has(language)) || (!language && looksLikeMarkdown(text));

    if (isMarkdown) {
      return (
        <div
          className={cn(
            markdownProseClassName,
            'border-border bg-muted/30 my-2 rounded border p-4',
          )}
        >
          <Suspense fallback={<div className="text-sm whitespace-pre-wrap">{text}</div>}>
            <LazyNestedMarkdown content={text} />
          </Suspense>
        </div>
      );
    }

    // JSON on one line (an agent's structured answer) is shown indented.
    const prettyJson = prettyJsonFence(language ?? '', text);
    const label = prettyJson ? 'json' : language;

    return (
      <div className="group/codeblock scroll-fade-frame scroll-fade-frame-muted bg-muted relative my-2 rounded">
        <pre className="scroll-fade-xy m-0 max-h-[50vh] overflow-auto p-2 font-mono text-[length:var(--code-font-size)] leading-relaxed">
          {label && (
            <div className="text-muted-foreground/80 text-2xs mb-1 tracking-wider uppercase select-none">
              {label}
            </div>
          )}
          {prettyJson ? <HighlightedCode code={prettyJson} language="json" /> : children}
        </pre>
        <CopyButton text={prettyJson ?? text} />
      </div>
    );
  },
};
