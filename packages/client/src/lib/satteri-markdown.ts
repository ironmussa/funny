import DOMPurify from 'dompurify';
// Type-only: the WASM compiler itself is loaded lazily in loadSatteriCompiler().
import type {
  MdastPluginEntry,
  MdastTarget,
  MdastVisitorContext,
  PluginFactoryContext,
} from 'satteri';

/** Maximum source + sanitized HTML retained by the shared markdown cache. */
const SATTERI_MARKDOWN_CACHE_MAX_BYTES = 2 * 1024 * 1024;

const encoder = new TextEncoder();

interface CacheEntry {
  content: string;
  html: string;
  bytes: number;
}

/**
 * An LRU that accounts for the actual memory retained by a markdown entry.
 *
 * The map is keyed by a stable content hash. Keeping the source alongside the
 * result makes a hash collision a cache miss rather than returning another
 * message's HTML.
 */
export class ByteLruCache {
  private readonly entries = new Map<string, CacheEntry>();
  private retainedBytes = 0;

  constructor(private readonly maxBytes = SATTERI_MARKDOWN_CACHE_MAX_BYTES) {}

  get(content: string): string | undefined {
    const key = hashMarkdownContent(content);
    const entry = this.entries.get(key);
    if (!entry || entry.content !== content) return undefined;

    // Map insertion order is the LRU order. Move a hit to the end.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.html;
  }

  set(content: string, html: string): void {
    const key = hashMarkdownContent(content);
    const bytes = byteLength(content) + byteLength(html);
    const previous = this.entries.get(key);

    if (previous) {
      this.entries.delete(key);
      this.retainedBytes -= previous.bytes;
    }

    // An individual answer larger than the cap remains renderable, but is not
    // retained forever at the cost of every other cached message.
    if (bytes > this.maxBytes) return;

    this.entries.set(key, { content, html, bytes });
    this.retainedBytes += bytes;

    while (this.retainedBytes > this.maxBytes) {
      const oldestKey: string | undefined = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      this.retainedBytes -= oldest?.bytes ?? 0;
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.retainedBytes;
  }
}

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

/** A fast, stable FNV-1a 64-bit key; the source check in ByteLruCache handles collisions. */
function hashMarkdownContent(content: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < content.length; index++) {
    hash ^= BigInt(content.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `${hash.toString(16)}:${content.length}`;
}

// Allows HTTPS/mail/tel, `file:` links (agents link local files as
// file:///abs/path; the message view opens them in the preview popup) plus ordinary relative file paths. DOMPurify's default
// pattern accepts relative paths only when they begin with punctuation, while
// chat links commonly begin with `packages/` or `src/`. The path branch has no
// colon, so it cannot admit javascript:, data:, or another custom protocol.
const SAFE_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|file):[^\s]*|(?:\/|\.{1,2}\/|#|\?)[^]*|[a-z0-9][a-z0-9._/-]*(?:[?#][^]*)?)$/i;

const SATTERI_SANITIZE_CONFIG = {
  USE_PROFILES: { html: true },
  ADD_TAGS: ['details', 'summary'],
  ADD_ATTR: ['checked', 'disabled', 'open', 'start', 'type'],
  ALLOW_DATA_ATTR: false,
  // Security M11: agent output is attacker-influenced (prompt injection). Form
  // controls and form-submission attributes would let it build same-origin
  // POST forms or fake buttons; `style` would let it position overlays.
  FORBID_ATTR: [
    'style',
    'action',
    'form',
    'formaction',
    'formenctype',
    'formmethod',
    'formnovalidate',
    'formtarget',
    'method',
  ],
  FORBID_TAGS: [
    'button',
    'datalist',
    'embed',
    'fieldset',
    'form',
    'iframe',
    'object',
    'optgroup',
    'option',
    'output',
    'script',
    'select',
    'style',
    'textarea',
  ],
  ALLOWED_URI_REGEXP: SAFE_URI_REGEXP,
};

/**
 * Class names the Sätteri compiler itself emits (GFM task lists, footnotes,
 * fenced-code languages). Anything else in a `class` attribute came from raw
 * HTML in the message and is dropped — otherwise Tailwind utilities such as
 * `fixed inset-0 z-50 opacity-0` could turn agent output into an invisible
 * full-screen click trap. Classes added by the renderer's DOM post-processing
 * are applied after sanitization and are unaffected.
 */
const SATTERI_ALLOWED_CLASSES = new Set([
  'contains-task-list',
  'task-list-item',
  'footnotes',
  'sr-only',
  'data-footnote-backref',
]);
const SATTERI_LANGUAGE_CLASS = /^language-[\w#+.-]+$/;

function filterSatteriClasses(value: string): string {
  return value
    .split(/\s+/)
    .filter((token) => SATTERI_ALLOWED_CLASSES.has(token) || SATTERI_LANGUAGE_CLASS.test(token))
    .join(' ');
}

let satteriPurifier: ReturnType<typeof DOMPurify> | null = null;

/**
 * A dedicated DOMPurify instance so these hooks never leak into other
 * sanitizer call sites that share the default instance.
 */
function getSatteriPurifier(): ReturnType<typeof DOMPurify> {
  if (satteriPurifier) return satteriPurifier;
  const purifier = DOMPurify(window);
  purifier.addHook('uponSanitizeAttribute', (_node, event) => {
    if (event.attrName !== 'class') return;
    const filtered = filterSatteriClasses(event.attrValue);
    if (filtered) event.attrValue = filtered;
    else event.keepAttr = false;
  });
  purifier.addHook('afterSanitizeAttributes', (node) => {
    // The only legitimate <input> is a read-only GFM task-list checkbox.
    if (node.nodeName !== 'INPUT') return;
    node.setAttribute('type', 'checkbox');
    node.setAttribute('disabled', '');
  });
  satteriPurifier = purifier;
  return purifier;
}

/**
 * The only sanitizer used for Sätteri output. Never insert raw compiler output
 * into the DOM: Sätteri intentionally preserves raw HTML from markdown.
 */
export function sanitizeSatteriHtml(rawHtml: string): string {
  return getSatteriPurifier().sanitize(rawHtml, SATTERI_SANITIZE_CONFIG);
}

type MarkdownCompiler = (content: string) => string | Promise<string>;
type HtmlSanitizer = (rawHtml: string) => string;

interface SafeMarkdownRendererOptions {
  compile: MarkdownCompiler;
  sanitizer?: HtmlSanitizer;
  cache?: ByteLruCache;
}

/**
 * Factory kept public for deterministic unit tests; production uses the
 * lazily-loaded Sätteri compiler below.
 */
export function createSafeMarkdownRenderer({
  compile,
  sanitizer = sanitizeSatteriHtml,
  cache = new ByteLruCache(),
}: SafeMarkdownRendererOptions): (content: string) => Promise<string> {
  return async (content) => {
    const cached = cache.get(content);
    if (cached !== undefined) return cached;

    const html = sanitizer(await compile(content));
    cache.set(content, html);
    return html;
  };
}

type MdastLink = Extract<MdastTarget, { type: 'link' }>;

const HAS_FILE_EXTENSION_RE = /\.[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * Href for an Obsidian-style `[[target]]` link. Sätteri emits the bare target
 * (`slug`), which names a note, not a file: a target without an extension
 * points at `target.md` beside the document, so the existing local-file link
 * handling opens it. A `#heading` or `|alias` is already split off by the parser.
 */
export function wikilinkHref(target: string): string {
  return HAS_FILE_EXTENSION_RE.test(target) ? target : `${target}.md`;
}

/**
 * Sätteri parses `[[target]]` into an ordinary `link` node, indistinguishable
 * from `[text](target)` once rendered. Its source position is not: a wiki link
 * starts with `[[`. The factory drops out for documents without `[[`, which
 * keeps them on Sätteri's plugin-free one-call path.
 */
// `satisfies`, not an annotation: Sätteri infers from the visitor's declared
// `void` return that the compile is synchronous, which the sync render path needs.
const wikilinkHrefPlugin = (({ source }: PluginFactoryContext) => {
  if (!source.includes('[[')) return false;
  return {
    name: 'funny-wikilink-href',
    options: { position: true },
    link(node: Readonly<MdastLink>, ctx: MdastVisitorContext): void {
      const offset = node.position?.start.offset;
      if (offset === undefined || !source.startsWith('[[', offset)) return;
      const href = wikilinkHref(node.url);
      if (href !== node.url) ctx.setProperty(node, 'url', href);
    },
  };
}) satisfies MdastPluginEntry;

let compilerPromise: Promise<MarkdownCompiler> | null = null;
let loadedCompiler: ((content: string) => string) | null = null;

function loadSatteriCompiler(): Promise<MarkdownCompiler> {
  compilerPromise ??= import('satteri').then(({ markdownToHtml }) => {
    loadedCompiler = (content) =>
      markdownToHtml(content, {
        features: { gfm: true, wikilinks: true },
        mdastPlugins: [wikilinkHrefPlugin],
      }).html;
    return loadedCompiler;
  });
  return compilerPromise;
}

const productionCache = new ByteLruCache();

/** Avoid a plain-text frame when the compiler or sanitized result is already available. */
export function renderReadyMarkdownToSafeHtml(content: string): string | undefined {
  const cached = productionCache.get(content);
  if (cached !== undefined) return cached;
  if (!loadedCompiler) return undefined;
  const html = sanitizeSatteriHtml(loadedCompiler(content));
  productionCache.set(content, html);
  return html;
}

/**
 * Compile GFM markdown through browser-only Sätteri WASM and sanitize before
 * returning HTML. Dynamic import keeps the ~733 KB gzip WASM out of the legacy
 * renderer's initial path.
 */
export const renderMarkdownToSafeHtml = createSafeMarkdownRenderer({
  compile: async (content) => (await loadSatteriCompiler())(content),
  cache: productionCache,
});
