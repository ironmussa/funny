import {
  Component,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { MarkdownGitHubRef } from '@/components/thread/MarkdownGitHubRef';
import { MarkdownThreadLink } from '@/components/thread/MessageThreadLink';
import { toast } from '@/components/ui/toast';
import { readProject } from '@/data/projects/read';
import { readThreadRow } from '@/data/threads/read';
import { ensureHighlight, highlightCode } from '@/hooks/use-highlight';
import { toEditorUriWithLine, openFileInEditor, openFilePreview } from '@/lib/editor-utils';
import { MarkdownImage, markdownProseClassName } from '@/lib/markdown-components';
import {
  findBareFilePaths,
  getMarkdownFileLinkPath,
  isAbsoluteFilePath,
  resolveMarkdownFilePath,
} from '@/lib/markdown-file-links';
import { findBareGitHubRefs, githubRefOfLink, type GitHubRef } from '@/lib/markdown-github-refs';
import { getMarkdownThreadLinkId } from '@/lib/markdown-thread-links';
import { isMediaFile } from '@/lib/media-preview';
import { renderMarkdownToSafeHtml, renderReadyMarkdownToSafeHtml } from '@/lib/satteri-markdown';
import {
  splitSatteriMarkdownSegments,
  type SatteriMarkdownSegment,
} from '@/lib/satteri-markdown-segments';
import { metric } from '@/lib/telemetry';
import { focusedThreadId } from '@/lib/thread-focus';
import { cn } from '@/lib/utils';
import { getVisualizerForFence } from '@/lib/visualizer-registry';
import { useProjectStore } from '@/stores/project-store';
import { editorLabels, useSettingsStore } from '@/stores/settings-store';

import { FactoryAnswerCard } from './FactoryAnswerCard';
import { IssueAnswerCard } from './IssueAnswerCard';
import { ReviewAnswerCard } from './ReviewAnswerCard';

type RenderedSegment =
  | { type: 'html'; html: string }
  | Exclude<SatteriMarkdownSegment, { type: 'html' }>;

type RenderState =
  | { status: 'loading' }
  | { status: 'ready'; segments: RenderedSegment[] }
  | { status: 'failed' };

function getInitialRenderState(segments: SatteriMarkdownSegment[]): RenderState {
  const rendered: RenderedSegment[] = [];
  try {
    for (const segment of segments) {
      if (segment.type !== 'html') {
        rendered.push(segment);
        continue;
      }
      const html = renderReadyMarkdownToSafeHtml(segment.markdown);
      if (html === undefined) return { status: 'loading' };
      rendered.push({ type: 'html', html });
    }
    return { status: 'ready', segments: rendered };
  } catch {
    // The async path reports compilation failures and preserves the source.
    return { status: 'loading' };
  }
}

function getActiveFileBasePath(): string | null {
  const { selectedProjectId } = useProjectStore.getState();
  const thread = readThreadRow(focusedThreadId());
  // A scratch thread's projectId is '' (no project): fall back like a missing one.
  const projectPath = readProject(thread?.projectId || selectedProjectId)?.path;
  return thread?.worktreePath || projectPath || null;
}

/**
 * The absolute path a file link opens. A relative link left unresolved because
 * the thread or project was not loaded when the message rendered is resolved
 * now, at click time.
 */
function clickedFilePath(path: string, basePath: string | null | undefined): string | null {
  if (isAbsoluteFilePath(path)) return path;
  const base = basePath ?? getActiveFileBasePath();
  return base ? resolveMarkdownFilePath(path, base) : null;
}

function scheduleIdle(work: () => void): () => void {
  // SAFETY: lib.dom declares requestIdleCallback as always present, but Safari
  // lacks it; making both optional only widens the type so the check below compiles.
  const idleWindow = window as Window & {
    cancelIdleCallback?: (id: number) => void;
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  };
  if (idleWindow.requestIdleCallback) {
    const id = idleWindow.requestIdleCallback(work, { timeout: 200 });
    return () => idleWindow.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(work, 0);
  return () => window.clearTimeout(id);
}

function SatteriRenderError({
  content,
  reason,
}: {
  content: string;
  reason: 'compile' | 'render';
}) {
  return (
    <div
      className="border-destructive/40 bg-destructive/5 text-foreground rounded border p-3 text-sm"
      data-satteri-error={reason}
      role="alert"
    >
      <p className="text-muted-foreground mb-2">
        Markdown could not be rendered. Showing the original message text.
      </p>
      <pre className="overflow-x-auto whitespace-pre-wrap">{content}</pre>
    </div>
  );
}

function setCopyButtonIcon(button: HTMLButtonElement, icon: 'copy' | 'check'): void {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('data-satteri-copy-icon', icon);
  svg.classList.add('icon-base', 'copy-feedback-icon');
  if (icon === 'check') svg.classList.add('text-green-600');

  const paths: Array<[tag: string, attributes: string[]]> =
    icon === 'copy'
      ? [
          ['rect', ['width', '14', 'height', '14', 'x', '8', 'y', '8', 'rx', '2', 'ry', '2']],
          ['path', ['d', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2']],
        ]
      : [['path', ['d', 'M20 6 9 17l-5-5']]];

  for (const [tag, attributes] of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (let index = 0; index < attributes.length; index += 2) {
      path.setAttribute(attributes[index], attributes[index + 1]);
    }
    svg.append(path);
  }

  button.replaceChildren(svg);
}

/** A link to a file opens media in preview, or code files in the configured editor. */
function enhanceFileLink(link: HTMLAnchorElement, filePath: string, linkBase: string | null): void {
  const { defaultEditor, useInternalEditor } = useSettingsStore.getState();
  const resolvedPath = resolveMarkdownFilePath(filePath, linkBase);
  const isMedia = isMediaFile(resolvedPath.replace(/:\d+$/, ''));
  // An editor URI needs an absolute path; a relative one is resolved on click.
  const uri =
    !isMedia && isAbsoluteFilePath(resolvedPath)
      ? toEditorUriWithLine(resolvedPath, defaultEditor)
      : null;
  link.dataset.satteriFilePath = resolvedPath;
  link.classList.add('hover:underline');
  link.title =
    isMedia || useInternalEditor
      ? `Preview: ${resolvedPath}`
      : `Open in ${editorLabels[defaultEditor]}: ${resolvedPath}`;
  if (uri) link.href = uri;
}

function enhanceLink(link: HTMLAnchorElement, linkBase: string | null): void {
  const href = link.getAttribute('href');
  const filePath = getMarkdownFileLinkPath(href, link.textContent);
  if (filePath) {
    enhanceFileLink(link, filePath, linkBase);
    return;
  }
  // A link to a funny thread gets a chip beside it (`mountChips`); the
  // anchor keeps its URL and behaviour for when the thread cannot be read.
  const threadId = getMarkdownThreadLinkId(href);
  if (threadId) link.dataset.satteriThreadId = threadId;
  if (/^https?:\/\//i.test(href ?? '')) {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.classList.add('hover:underline');
  }
}

/** Text inside these is left alone: links, code blocks, controls and mounted chips. */
const NO_BARE_PATH_LINKS =
  'a, pre, button, script, style, [data-satteri-chip-host], [data-satteri-github-ref]';

function fileLinkFor(path: string, linkBase: string | null): HTMLAnchorElement {
  const link = document.createElement('a');
  link.setAttribute('href', path);
  link.dataset.satteriBarePath = 'true';
  enhanceFileLink(link, path, linkBase);
  return link;
}

/**
 * File paths the agent wrote as plain text (`/tmp/…/report.pdf`, `src/a.ts:12`)
 * open like file links: each becomes a link, and an inline code span holding
 * only a path is wrapped in one.
 */
function linkifyBareFilePaths(root: HTMLElement, linkBase: string | null): void {
  for (const code of root.querySelectorAll<HTMLElement>('code')) {
    wrapPathCodeSpan(code, linkBase);
  }
  for (const node of proseTextNodes(root)) {
    linkifyTextNode(node, linkBase);
  }
}

/** Wraps an inline code span that holds only a file path in a file link. */
function wrapPathCodeSpan(code: HTMLElement, linkBase: string | null): void {
  if (code.closest(NO_BARE_PATH_LINKS)) return;
  const text = (code.textContent ?? '').trim();
  const [match] = findBareFilePaths(text);
  if (match?.path !== text) return;
  const link = fileLinkFor(match.path, linkBase);
  code.replaceWith(link);
  link.append(code);
}

/** The text nodes of `root` outside links, code and the other skipped elements. */
function proseTextNodes(root: HTMLElement): Text[] {
  const skipped = `${NO_BARE_PATH_LINKS}, code`;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && !node.parentElement?.closest(skipped)) nodes.push(node);
  }
  return nodes;
}

/** Replaces each file path in a text node with a file link. */
function linkifyTextNode(node: Text, linkBase: string | null): void {
  const text = node.data;
  const matches = findBareFilePaths(text);
  if (matches.length === 0) return;
  const fragment = document.createDocumentFragment();
  let cursor = 0;
  for (const { start, end, path } of matches) {
    fragment.append(text.slice(cursor, start));
    const link = fileLinkFor(path, linkBase);
    link.textContent = path;
    fragment.append(link);
    cursor = end;
  }
  fragment.append(text.slice(cursor));
  node.replaceWith(fragment);
}

/**
 * `basePath` is the folder relative links resolve against: the previewed file's
 * own folder for a Markdown file preview, else the active thread's workspace.
 */
function enhanceStaticHtml(root: HTMLElement, linkBase: string | null): void {
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    enhanceLink(link, linkBase);
  }
  linkifyBareFilePaths(root, linkBase);

  for (const table of root.querySelectorAll<HTMLTableElement>('table')) {
    if (table.parentElement?.classList.contains('overflow-x-auto')) continue;
    const wrapper = document.createElement('div');
    wrapper.className = 'overflow-x-auto';
    table.replaceWith(wrapper);
    wrapper.append(table);
  }

  for (const pre of root.querySelectorAll<HTMLElement>('pre')) {
    if (pre.dataset.satteriEnhanced === 'true') continue;
    const code = pre.querySelector<HTMLElement>('code');
    if (!code) continue;
    pre.dataset.satteriEnhanced = 'true';
    pre.classList.add(
      'scroll-fade-y',
      'm-0',
      'max-h-[50vh]',
      'overflow-auto',
      'p-2',
      'font-mono',
      // The chat's code scale: the size of the message text and its inline code.
      'text-[length:var(--code-font-size)]',
      'leading-relaxed',
    );
    // Apply the highlighted block's box model before the first paint. Language
    // loading only replaces this element's text with token spans, so it must
    // not be allowed to alter the block height after it is visible.
    code.classList.add(
      'hljs',
      'block',
      'font-mono',
      'text-[length:var(--code-font-size)]',
      'leading-relaxed',
    );

    const group = document.createElement('div');
    group.className = 'group/codeblock bg-muted relative my-2 rounded';
    pre.replaceWith(group);
    group.append(pre);

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.dataset.satteriCopy = 'true';
    copy.dataset.testid = 'satteri-code-copy';
    copy.setAttribute('aria-label', 'Copy code');
    copy.className =
      'text-muted-foreground hover:bg-background/50 hover:text-foreground absolute top-2 right-2 rounded p-1 opacity-0 transition-opacity group-hover/codeblock:opacity-100 touch-target [@media(hover:none)]:bg-muted [@media(hover:none)]:opacity-100';
    setCopyButtonIcon(copy, 'copy');
    group.append(copy);
  }
}

/** Wraps each `#N` written as text, so a chip can take its place (`mountChips`). */
function markBareGitHubRefs(root: HTMLElement): void {
  for (const node of proseTextNodes(root)) {
    const text = node.data;
    const refs = findBareGitHubRefs(text);
    if (refs.length === 0) continue;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const { start, end, number } of refs) {
      const original = document.createElement('span');
      original.dataset.satteriGithubRef = String(number);
      original.textContent = text.slice(start, end);
      fragment.append(text.slice(cursor, start), original);
      cursor = end;
    }
    fragment.append(text.slice(cursor));
    node.replaceWith(fragment);
  }
}

/** Marks the message's references to a GitHub issue or PR: links and plain `#N`. */
function markGitHubRefs(root: HTMLElement): void {
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (link.closest('[data-satteri-chip-host]')) continue;
    const ref = githubRefOfLink(link.getAttribute('href'), link.textContent);
    if (ref) link.dataset.satteriGithubRef = String(ref.number);
  }
  markBareGitHubRefs(root);
}

/** What a chip of the message stands for: a funny thread, or a GitHub issue or PR. */
type ChipTarget = { type: 'thread'; threadId: string } | { type: 'github'; ref: GitHubRef };

/** A chip rendered into `host`, a span just before the link or text it replaces. */
interface ChipMount {
  key: number;
  host: HTMLElement;
  target: ChipTarget;
  /** Shows the link or text as it was written (the chip cannot be shown) or hides it. */
  showOriginal: (shown: boolean) => void;
}

const chipHostKeys = new WeakMap<HTMLElement, number>();
let nextChipHostKey = 0;

function chipTargetOf(original: HTMLElement): ChipTarget | null {
  const { satteriThreadId, satteriGithubRef } = original.dataset;
  if (satteriThreadId) return { type: 'thread', threadId: satteriThreadId };
  if (!satteriGithubRef) return null;
  const ref =
    original instanceof HTMLAnchorElement
      ? githubRefOfLink(original.getAttribute('href'), original.textContent)
      : { number: Number(satteriGithubRef) };
  return ref && { type: 'github', ref };
}

/** The span before `original` that holds its chip, made on first use. */
function chipHostFor(original: HTMLElement, target: ChipTarget): HTMLElement {
  const previous = original.previousElementSibling;
  if (
    previous instanceof HTMLElement &&
    previous.dataset.satteriChipHost !== undefined &&
    previous.nextSibling === original
  ) {
    return previous;
  }
  const host = document.createElement('span');
  host.dataset.satteriChipHost = '';
  original.before(host);
  // A thread chip shows while its thread loads; a GitHub one only once it is known.
  if (target.type === 'thread') original.hidden = true;
  return host;
}

/**
 * The chips of the references in this message's own HTML segments (a nested
 * message mounts its own). Each reference gets a host span once; a segment
 * whose HTML is replaced gets new references and new hosts.
 */
function mountChips(root: HTMLElement): ChipMount[] {
  const mounts: ChipMount[] = [];
  const originals = Array.from(root.children)
    .filter((child) => child instanceof HTMLElement && child.dataset.satteriHtml !== undefined)
    .flatMap((segment) =>
      Array.from(
        segment.querySelectorAll<HTMLElement>(
          'a[data-satteri-thread-id], [data-satteri-github-ref]',
        ),
      ),
    )
    // A chip already shown is a link too, inside its host.
    .filter((original) => !original.closest('[data-satteri-chip-host]'));
  for (const original of originals) {
    const target = chipTargetOf(original);
    if (!target) continue;
    const host = chipHostFor(original, target);
    let key = chipHostKeys.get(host);
    if (key === undefined) {
      key = nextChipHostKey++;
      chipHostKeys.set(host, key);
    }
    mounts.push({ key, host, target, showOriginal: (shown) => (original.hidden = !shown) });
  }
  return mounts;
}

function sameMounts(a: ChipMount[], b: ChipMount[]): boolean {
  return a.length === b.length && a.every((mount, index) => mount.key === b[index].key);
}

function highlightCodeBlocks(root: HTMLElement): void {
  for (const code of root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
    if (code.dataset.satteriHighlighted === 'true') continue;
    const language = Array.from(code.classList).find((className) =>
      className.startsWith('language-'),
    );
    if (!language) continue;
    code.dataset.satteriHighlighted = 'true';
    const source = code.textContent ?? '';
    void ensureHighlight(source, language.slice('language-'.length)).then((available) => {
      if (available && code.isConnected && code.textContent === source) {
        // Both highlighters escape source before producing token markup.
        code.innerHTML = highlightCode(source, language.slice('language-'.length));
      }
    });
  }
}

class SatteriErrorBoundary extends Component<
  { content: string; children: ReactNode },
  { failed: boolean; content: string }
> {
  state = { failed: false, content: this.props.content };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // Reset for each new message version, so a malformed streaming delta cannot
  // pin the completed message to the error state. This replaces a
  // content-keyed remount, which tore down and rebuilt the whole subtree
  // (DOM, islands, code highlighting) on every streamed chunk.
  static getDerivedStateFromProps(
    props: { content: string },
    state: { failed: boolean; content: string },
  ) {
    return props.content === state.content ? null : { failed: false, content: props.content };
  }

  componentDidCatch() {
    metric('markdown.satteri_error', 1, { unit: '1', attributes: { reason: 'render' } });
  }

  render() {
    return this.state.failed ? (
      <SatteriRenderError content={this.props.content} reason="render" />
    ) : (
      this.props.children
    );
  }
}

function MarkdownIsland({
  segment,
  basePath,
  githubRefs,
}: {
  segment: Exclude<RenderedSegment, { type: 'html' }>;
  basePath?: string | null;
  githubRefs?: boolean;
}) {
  if (segment.type === 'image') {
    return <MarkdownImage src={segment.src} alt={segment.alt} title={segment.title} />;
  }
  if (segment.type === 'nested-markdown') {
    return (
      <div
        className={cn(markdownProseClassName, 'border-border bg-muted/30 my-2 rounded border p-4')}
      >
        <SatteriMessageContent
          content={segment.markdown}
          basePath={basePath}
          githubRefs={githubRefs}
        />
      </div>
    );
  }

  const renderBody = (body: string) => (
    <SatteriMessageContent content={body} basePath={basePath} githubRefs={githubRefs} />
  );
  if (segment.type === 'issue-answer') {
    return <IssueAnswerCard answer={segment.answer} renderBody={renderBody} />;
  }
  if (segment.type === 'review-answer') {
    return <ReviewAnswerCard answer={segment.answer} renderBody={renderBody} />;
  }
  if (segment.type === 'factory-answer') {
    return <FactoryAnswerCard answer={segment.answer} renderBody={renderBody} />;
  }

  const visualizer = getVisualizerForFence(segment.language);
  if (!visualizer)
    return (
      <SatteriMessageContent content={`\`\`\`${segment.language}\n${segment.source}\n\`\`\``} />
    );
  const Visualizer = visualizer.Component;
  return (
    <div className="my-2">
      <div className="bg-muted overflow-x-auto rounded p-2">
        <div className="text-muted-foreground/80 text-2xs mb-1 tracking-wider uppercase select-none">
          {segment.language}
        </div>
        <Visualizer source={segment.source} />
      </div>
    </div>
  );
}

/**
 * A compiled HTML segment. Memoized: React re-applies `dangerouslySetInnerHTML`
 * whenever it gets a new props object, which would drop the DOM enhancements
 * (thread-link hosts, copy buttons, highlighting) on any re-render of the message.
 */
const HtmlSegment = memo(function HtmlSegment({ html }: { html: string }) {
  return (
    <div
      data-satteri-html=""
      // eslint-disable-next-line react-dom/no-dangerously-set-innerhtml -- renderMarkdownToSafeHtml sanitizes every compiler result
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

function SatteriMessageContentInner({
  content,
  basePath,
  githubRefs = false,
}: {
  content: string;
  basePath?: string | null;
  githubRefs?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { t } = useTranslation();
  const copyText = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        toast.success(t('common.copied', 'Copied'));
        return true;
      } catch {
        toast.error(t('common.copyFailed', 'Could not copy to clipboard'));
        return false;
      }
    },
    [t],
  );
  const copyTimers = useRef(new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = copyTimers.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);
  const segments = useMemo(
    () =>
      splitSatteriMarkdownSegments(content, (language) => Boolean(getVisualizerForFence(language))),
    [content],
  );
  // Rendered synchronously when the compiler is ready (the common case);
  // otherwise the async result is kept with the segments it belongs to, so a
  // newer message version never shows an older compile.
  const initialState = useMemo(() => getInitialRenderState(segments), [segments]);
  const [asyncResult, setAsyncResult] = useState<{
    segments: SatteriMarkdownSegment[];
    state: RenderState;
  } | null>(null);
  const state: RenderState =
    initialState.status !== 'loading'
      ? initialState
      : asyncResult?.segments === segments
        ? asyncResult.state
        : initialState;

  useEffect(() => {
    if (initialState.status !== 'loading') return;
    let cancelled = false;
    void Promise.all(
      segments.map(async (segment): Promise<RenderedSegment> => {
        if (segment.type !== 'html') return segment;
        return { type: 'html', html: await renderMarkdownToSafeHtml(segment.markdown) };
      }),
    )
      .then((renderedSegments) => {
        if (!cancelled)
          setAsyncResult({ segments, state: { status: 'ready', segments: renderedSegments } });
      })
      .catch(() => {
        if (!cancelled) {
          metric('markdown.satteri_error', 1, { unit: '1', attributes: { reason: 'compile' } });
          setAsyncResult({ segments, state: { status: 'failed' } });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [segments, initialState.status]);

  const [chips, setChips] = useState<ChipMount[]>([]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || state.status !== 'ready') return;
    enhanceStaticHtml(root, basePath ?? getActiveFileBasePath());
    if (githubRefs) markGitHubRefs(root);
    const mounts = mountChips(root);
    setChips((prev) => (sameMounts(prev, mounts) ? prev : mounts));
    return scheduleIdle(() => highlightCodeBlocks(root));
  }, [state, basePath, githubRefs]);

  const onClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target instanceof Element ? event.target : null;
      const copy = target?.closest<HTMLButtonElement>('[data-satteri-copy]');
      if (copy) {
        const code = copy.parentElement?.querySelector('pre > code')?.textContent ?? '';
        void copyText(code).then((success) => {
          if (!success || !rootRef.current?.contains(copy)) return;
          clearTimeout(copyTimers.current.get(copy));
          copy.setAttribute('aria-label', 'Copied');
          setCopyButtonIcon(copy, 'check');
          copyTimers.current.set(
            copy,
            setTimeout(() => {
              copy.setAttribute('aria-label', 'Copy code');
              setCopyButtonIcon(copy, 'copy');
              copyTimers.current.delete(copy);
            }, 2000),
          );
        });
        return;
      }

      const link = target?.closest<HTMLAnchorElement>('a[data-satteri-file-path]');
      const linkPath = link?.dataset.satteriFilePath;
      if (!link || !linkPath) return;
      event.preventDefault();
      const resolvedPath = clickedFilePath(linkPath, basePath);
      if (!resolvedPath) {
        toast.error('Failed to open file', {
          description: `No project folder to resolve ${linkPath} against`,
        });
        return;
      }
      const pathWithoutLine = resolvedPath.replace(/:\d+$/, '');
      if (isMediaFile(pathWithoutLine) || useSettingsStore.getState().useInternalEditor) {
        openFilePreview(resolvedPath, basePath ?? getActiveFileBasePath());
        return;
      }
      const uri = toEditorUriWithLine(resolvedPath);
      if (uri) window.location.href = uri;
      else openFileInEditor(resolvedPath);
    },
    [basePath, copyText],
  );

  if (state.status === 'loading') {
    return (
      <div
        className={cn(markdownProseClassName, 'text-foreground whitespace-pre-wrap')}
        data-satteri-pending="true"
      >
        {content}
      </div>
    );
  }
  if (state.status === 'failed') {
    return <SatteriRenderError content={content} reason="compile" />;
  }

  return (
    // Clicks are delegated to sanitized nested links and copy buttons; this container is not a control.
    // react-doctor-disable-next-line react-doctor/click-events-have-key-events, react-doctor/no-static-element-interactions
    <div
      ref={rootRef}
      className={cn(markdownProseClassName, 'overflow-hidden')}
      onClick={onClick}
      data-testid="satteri-markdown"
    >
      {state.segments.map((segment, index) =>
        segment.type === 'html' ? (
          // Segment order is fixed by the source; a segment only rewrites its
          // DOM when its HTML changed, so finished segments keep their DOM.
          // react-doctor-disable-next-line no-array-index-as-key
          <HtmlSegment key={`html-${index}`} html={segment.html} />
        ) : (
          // Islands cannot reorder within a compiled result; they stay mounted while text streams.
          // react-doctor-disable-next-line no-array-index-as-key
          <MarkdownIsland
            key={`island-${index}`}
            segment={segment}
            basePath={basePath}
            githubRefs={githubRefs}
          />
        ),
      )}
      {chips.map(({ key, host, target, showOriginal }) =>
        createPortal(
          target.type === 'thread' ? (
            <MarkdownThreadLink threadId={target.threadId} showAnchor={showOriginal} />
          ) : (
            <MarkdownGitHubRef githubRef={target.ref} showOriginal={showOriginal} />
          ),
          host,
          key,
        ),
      )}
    </div>
  );
}

export const SatteriMessageContent = memo(function SatteriMessageContent({
  content,
  basePath,
  githubRefs,
}: {
  content: string;
  /** Folder relative links resolve against; defaults to the active thread's workspace. */
  basePath?: string | null;
  /** Show references to the project's issues and PRs as chips (a thread's messages). */
  githubRefs?: boolean;
}) {
  return (
    <SatteriErrorBoundary content={content}>
      <SatteriMessageContentInner content={content} basePath={basePath} githubRefs={githubRefs} />
    </SatteriErrorBoundary>
  );
});
