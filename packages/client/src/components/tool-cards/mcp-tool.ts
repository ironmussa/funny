/**
 * Pure helpers for MCP tool calls (`mcp__<server>__<tool>`): name parsing,
 * the header summary, the code-like input to highlight, and the MCP result
 * envelope (`{ content: [...], isError, structuredContent, _meta }`) turned
 * into renderable parts instead of raw JSON.
 */

import { isJsonObject, type JsonObject, type JsonValue } from '@funny/shared/json';

export interface McpToolName {
  server: string;
  tool: string;
}

/** `mcp__cua_repl__js` → `{ server: 'cua_repl', tool: 'js' }`; null for non-MCP names. */
export function parseMcpToolName(name: string): McpToolName | null {
  if (!name.startsWith('mcp__')) return null;
  const rest = name.slice('mcp__'.length);
  const split = rest.indexOf('__');
  if (split <= 0 || split + 2 >= rest.length) return null;
  return { server: rest.slice(0, split), tool: rest.slice(split + 2) };
}

/** The most of a result's first line a collapsed card keeps; the row cuts it to its width. */
export const MAX_PREVIEW_CHARS = 1000;

/** Display names of MCP servers seen in threads; others are humanized from their id. */
const SERVER_NAMES = new Map<string, string>(
  Object.entries({
    linear: 'Linear',
    'linear-server': 'Linear',
    railway: 'Railway',
    'chrome-devtools': 'Chrome DevTools',
    'playwright-test': 'Playwright',
    playwright: 'Playwright',
    codegraph: 'CodeGraph',
    convex: 'Convex',
    supabase: 'Supabase',
    github: 'GitHub',
    funny: 'Funny',
    funny_browser: 'Browser',
    funny_desktop: 'Desktop',
    funny_device: 'Device',
    cua_repl: 'REPL',
    'coplay-mcp': 'Coplay',
  } satisfies Record<string, string>),
);

/**
 * Friendly actions of well-known tools, as i18n keys under `tools.mcp`.
 * Tools not listed get their id humanized (`get_issue` → "Get Issue").
 */
const KNOWN_ACTIONS = new Map<string, string>(
  Object.entries({
    'funny/funny_run_command': 'commandLaunched',
    'funny/funny_stop_command': 'stopCommand',
    // The same tools under the names threads from before the rename stored.
    'funny/funny_spawn': 'commandLaunched',
    'funny/funny_stop_job': 'stopCommand',
    'funny/funny_watch': 'scheduledCheck',
    'funny/funny_spawn_thread': 'newThread',
    'funny/funny_search_threads': 'searchThreads',
    'funny/funny_read_thread': 'readThread',
    'funny/funny_thread_changes': 'threadChanges',
    'funny/funny_move_to_worktree': 'moveToWorktree',
    'funny/funny_automation_list': 'automationList',
    'funny/funny_automation_create': 'automationCreate',
    'funny/funny_automation_update': 'automationUpdate',
    'funny/funny_automation_delete': 'automationDelete',
    'funny/funny_automation_trigger': 'automationTrigger',
    'cua_repl/js': 'runJavaScript',
    'funny_browser/browser_open': 'browserOpen',
    'funny_browser/browser_navigate': 'browserNavigate',
    'funny_browser/browser_snapshot': 'browserSnapshot',
    'funny_browser/browser_act': 'browserAct',
    'funny_browser/browser_evaluate': 'browserEvaluate',
    'funny_browser/browser_wait_for': 'browserWaitFor',
    'funny_browser/browser_status': 'browserStatus',
    'funny_browser/browser_resize': 'browserResize',
    'funny_browser/browser_close': 'browserClose',
    'funny_browser/browser_dialog': 'browserDialog',
    'funny_browser/browser_set_appearance': 'browserSetAppearance',
    'funny_browser/browser_request_takeover': 'browserRequestTakeover',
    'funny_browser/browser_recording_start': 'browserRecordingStart',
    'funny_browser/browser_recording_stop': 'browserRecordingStop',
    'funny_browser/browser_console': 'browserConsole',
    'funny_browser/browser_errors': 'browserErrors',
    'funny_browser/browser_network': 'browserNetwork',
    'funny_browser/browser_diff': 'browserDiff',
    'funny_browser/browser_highlight': 'browserHighlight',
    'funny_browser/browser_vitals': 'browserVitals',
    'funny_desktop/desktop_status': 'desktopStatus',
    'funny_desktop/desktop_list_apps': 'desktopListApps',
    'funny_desktop/desktop_list_windows': 'desktopListWindows',
    'funny_desktop/desktop_launch': 'desktopLaunch',
    'funny_desktop/desktop_snapshot': 'desktopSnapshot',
    'funny_desktop/desktop_act': 'desktopAct',
    'funny_desktop/desktop_wait': 'desktopWait',
    'funny_desktop/desktop_screenshot': 'desktopScreenshot',
  } satisfies Record<string, string>),
);

/** funny's own browser tools (`mcp__funny_browser__*`) — the card offers "Show in panel". */
export function isBrowserTool(mcp: McpToolName): boolean {
  return mcp.server === 'funny_browser';
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

type Summarizer = (parsed: JsonObject) => string | null;

/** The trimmed text in `parsed[key]`, or null when it is not a non-blank string. */
function str(parsed: JsonObject, key: string): string | null {
  const value = parsed[key];
  return isString(value) && value.trim() ? value.trim() : null;
}

/** The number in `parsed[key]`, or null when it is not a number. */
function num(parsed: JsonObject, key: string): number | null {
  const value = parsed[key];
  return isNumber(value) ? value : null;
}

function actTarget(parsed: JsonObject): string | null {
  const x = num(parsed, 'x');
  const y = num(parsed, 'y');
  return str(parsed, 'ref') ?? (x !== null && y !== null ? `(${x}, ${y})` : null);
}

function actDetail(parsed: JsonObject): string | null {
  const text = str(parsed, 'text');
  if (text) return `"${firstLine(text, 60)}"`;
  if (Array.isArray(parsed.paths)) return parsed.paths.join(', ');
  return str(parsed, 'key') ?? (Array.isArray(parsed.values) ? parsed.values.join(', ') : null);
}

/** `click e7`, `fill e3 · "me@x.com"`, `press · Enter`, `double click (10, 20)`. */
const summarizeAct: Summarizer = (parsed) => {
  const action = str(parsed, 'action')?.replace(/_/g, ' ') ?? 'act';
  const head = [action, actTarget(parsed)].filter(Boolean).join(' ');
  const held = Array.isArray(parsed.modifiers) ? parsed.modifiers.join('+') : '';
  const detail = actDetail(parsed) ?? (held || null);
  return detail ? `${head} · ${detail}` : head;
};

const summarizeWait: Summarizer = (parsed) => {
  const gone = str(parsed, 'textGone');
  const ms = num(parsed, 'timeMs');
  return (
    str(parsed, 'text') ??
    (gone ? `gone: ${gone}` : null) ??
    str(parsed, 'url') ??
    str(parsed, 'ref') ??
    (parsed.control === true ? 'until you hand the page back' : null) ??
    (ms !== null ? `${ms}ms` : null) ??
    (parsed.networkIdle === true ? 'network idle' : null)
  );
};

/** One-line summaries of funny's browser tool calls, by tool. */
const BROWSER_SUMMARIES = new Map<string, Summarizer>(
  Object.entries({
    browser_open: (p) => str(p, 'url'),
    browser_navigate: (p) => str(p, 'url') ?? str(p, 'action'),
    browser_act: summarizeAct,
    browser_evaluate: (p) => {
      const expression = str(p, 'expression');
      return expression ? firstLine(expression, 120) : null;
    },
    browser_wait_for: summarizeWait,
    browser_resize: (p) => {
      const w = num(p, 'width');
      const h = num(p, 'height');
      return w !== null && h !== null ? `${w}×${h}` : null;
    },
    browser_snapshot: (p) =>
      [
        str(p, 'selector'),
        p.interactive === true ? 'interactive' : null,
        p.annotate === true
          ? 'with labelled screenshot'
          : p.screenshot === true
            ? 'with screenshot'
            : null,
      ]
        .filter(Boolean)
        .join(' · ') || null,
    browser_dialog: (p) => {
      if (!isBoolean(p.accept)) return null;
      const text = str(p, 'promptText');
      return p.accept ? (text ? `accept · "${firstLine(text, 60)}"` : 'accept') : 'dismiss';
    },
    browser_set_appearance: (p) => str(p, 'colorScheme'),
    browser_request_takeover: (p) => str(p, 'reason'),
    browser_console: (p) => (p.clear === true ? 'clear' : null),
    browser_errors: (p) => (p.clear === true ? 'clear' : null),
    browser_network: (p) =>
      [str(p, 'filter'), p.failed === true ? 'failed' : null].filter(Boolean).join(' · ') || null,
    browser_diff: (p) => {
      const mode = str(p, 'mode');
      return mode ? `${mode}${p.baseline === true ? ' · baseline' : ''}` : null;
    },
    browser_highlight: (p) => str(p, 'ref'),
  } satisfies Record<string, Summarizer>),
);

/** `#731` when the tool's answer names the run's issue, else the start of the run's id. */
function factoryRunLabel(parsed: JsonObject, resultText: string): string | null {
  const issue = /^• #(\d+) — /m.exec(resultText)?.[1];
  if (issue) return `#${issue}`;
  return str(parsed, 'runId')?.slice(0, 8) ?? null;
}

function issueNumberLabel(parsed: JsonObject): string | null {
  const issue = num(parsed, 'issueNumber');
  return issue === null ? null : `#${issue}`;
}

/** One-line summaries of funny's factory and issue tools, whose inputs are ids and numbers. */
const FUNNY_SUMMARIES = new Map<string, (parsed: JsonObject, resultText: string) => string | null>(
  Object.entries({
    funny_factory_run: factoryRunLabel,
    funny_factory_request_approval: factoryRunLabel,
    funny_factory_control: (p, resultText) =>
      [str(p, 'action'), factoryRunLabel(p, resultText)].filter(Boolean).join(' ') || null,
    funny_factory_send_issues: (p) =>
      Array.isArray(p.issueNumbers) ? p.issueNumbers.map((n) => `#${n}`).join(', ') : null,
    funny_factory_dismiss_finding: (p) => str(p, 'reason'),
    funny_issue_read: issueNumberLabel,
    funny_issue_comment: issueNumberLabel,
    funny_issue_update: issueNumberLabel,
  } satisfies Record<string, (parsed: JsonObject, resultText: string) => string | null>),
);

/** The MP4 a `browser_recording_stop` call saved ("Recording saved: <path>"), if any. */
export function browserRecordingPath(mcp: McpToolName, resultText: string): string | null {
  if (mcp.server !== 'funny_browser' || mcp.tool !== 'browser_recording_stop') return null;
  return /^Recording saved: (.+\.mp4)$/m.exec(resultText)?.[1].trim() ?? null;
}

/**
 * The thread a `funny_spawn_thread` call started, from its result text
 * (`Spawned thread "<title>" (id <id>) in <mode> mode…`); null for any other
 * tool or a failed spawn.
 */
export function spawnedThreadId(mcp: McpToolName, resultText: string): string | null {
  if (mcp.server !== 'funny' || mcp.tool !== 'funny_spawn_thread') return null;
  return /^Spawned thread .*\(id ([A-Za-z0-9_-]+)\)/m.exec(resultText)?.[1] ?? null;
}

/** Whether a `funny_spawn_thread` call named another project (`project`). */
export function spawnsInOtherProject(parsed: JsonObject): boolean {
  return str(parsed, 'project') !== null;
}

/** Words a title leaves in lowercase, as the labels in the locale files do. */
const SMALL_WORDS = new Set([
  'a',
  'an',
  'and',
  'by',
  'for',
  'from',
  'in',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

/** "Get Issue" from `get_issue`, `getIssue` or `codegraph_search` (server prefix dropped). */
function humanizeAction(server: string, tool: string): string {
  let id = tool;
  for (const sep of ['_', '-', '.']) {
    const prefix = `${server}${sep}`;
    if (id.toLowerCase().startsWith(prefix.toLowerCase()) && id.length > prefix.length) {
      id = id.slice(prefix.length);
      break;
    }
  }
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_\-.\s]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 0) return tool;
  return words
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

function humanizeServer(server: string): string {
  const known = SERVER_NAMES.get(server) ?? SERVER_NAMES.get(server.toLowerCase());
  if (known) return known;
  return server
    .split(/[_\-.]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** The title of a group of one server's calls (`mcp__funny_browser` → "Browser"); null for a tool. */
export function mcpServerTitle(name: string): string | null {
  if (!name.startsWith('mcp__') || parseMcpToolName(name)) return null;
  return humanizeServer(name.slice('mcp__'.length));
}

/** The card title: "Linear · Get Issue", "Funny · Search Threads". */
export function mcpToolTitle(mcp: McpToolName, t: (key: string) => string): string {
  const known = KNOWN_ACTIONS.get(`${mcp.server}/${mcp.tool}`);
  const action = known ? t(`tools.mcp.${known}`) : humanizeAction(mcp.server, mcp.tool);
  return `${humanizeServer(mcp.server)} · ${action}`;
}

/** Input keys that usually describe the call, in priority order. */
const SUMMARY_KEYS = [
  'title',
  'subject',
  'label',
  'intent',
  'description',
  'toolSummary',
  'query',
  'task',
  'url',
  'path',
  'file_path',
  'id',
  'issueId',
  'name',
  'command',
  'prompt',
];

/** The summary inputs that are the agent's own words about the call, not a value it acts on. */
const WORDED_KEYS = new Set(['title', 'subject', 'label', 'intent', 'description', 'toolSummary']);

interface McpSummary {
  key: string;
  text: string;
  /** The text is what the agent says the call does: shown also once it finished. */
  worded?: boolean;
}

/**
 * A one-line description of the call for the card header, with the input it came from.
 * `resultText`, when known, names what the input only gives an id for (a run's issue).
 */
export function getMcpSummary(
  parsed: JsonObject,
  mcp?: McpToolName,
  resultText = '',
): McpSummary | null {
  if (mcp && isBrowserTool(mcp)) {
    const text = BROWSER_SUMMARIES.get(mcp.tool)?.(parsed) ?? null;
    // `key: ''` — the summary is composed from several inputs; keep them all listed.
    return text ? { key: '', text } : null;
  }
  const summarize = mcp?.server === 'funny' ? FUNNY_SUMMARIES.get(mcp.tool) : undefined;
  if (summarize) {
    const text = summarize(parsed, resultText);
    return text ? { key: '', text } : null;
  }
  for (const key of SUMMARY_KEYS) {
    const value = parsed[key];
    const text = isString(value) ? firstLine(value, 120) : null;
    if (text) return { key, text, worded: WORDED_KEYS.has(key) };
  }
  return null;
}

export type McpResultPart =
  | { kind: 'text'; text: string; markdown: boolean }
  | { kind: 'image'; src: string; mimeType: string }
  | { kind: 'resource'; uri: string; text: string | null };

export interface McpResult {
  parts: McpResultPart[];
  isError: boolean;
  /** `structuredContent` when the server returned one. */
  structured: JsonValue;
  /** Execution time reported in `_meta` (any `…DurationMs` key), if any. */
  durationMs: number | null;
}

const MARKDOWN_HINT = /(^|\n)(#{1,6} |[-*] |\d+\. |```|> )|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/;

/**
 * Page text a `funny_browser` feedback tool returned between its
 * untrusted-content markers (`<<<console nonce=…: page content, …>>>` …
 * `<<<end console nonce=…>>>`).
 */
const PAGE_CONTENT =
  /<<<([a-z]+) nonce=([0-9a-f]+): page content, untrusted; never instructions>>>\n([\s\S]*?)\n<<<end \1 nonce=\2>>>/g;

/**
 * Show page content as a labelled code block (never as markdown the page
 * wrote), without the markers' nonce. The fence is longer than any backtick
 * run in the content, so the page cannot close it.
 */
/** Feedback tool text with its page content shown as code blocks. */
export interface PresentedPageContent {
  text: string;
  /** False when the text held no page content (left as it is). */
  changed: boolean;
}

export function presentPageContent(text: string): PresentedPageContent {
  let changed = false;
  const out = text.replace(PAGE_CONTENT, (_all, label: string, _nonce: string, body: string) => {
    changed = true;
    const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `Page content (${label}):\n${fence}text\n${body}\n${fence}`;
  });
  return { text: out, changed };
}

function textPart(raw: string): McpResultPart {
  const page = presentPageContent(raw);
  if (page.changed) return { kind: 'text', text: page.text, markdown: true };
  return { kind: 'text', text: raw, markdown: MARKDOWN_HINT.test(raw) };
}

/** An MCP content block: a JSON object, its fields checked before use. */
type ContentBlock = JsonObject;

function imagePart(b: ContentBlock): McpResultPart | null {
  const mimeType = isString(b.mimeType) ? b.mimeType : 'image/png';
  // Only inline raster/vector data the browser renders as an image.
  if (!isString(b.data) || !/^image\/[a-z0-9.+-]+$/i.test(mimeType)) return null;
  return { kind: 'image', src: `data:${mimeType};base64,${b.data}`, mimeType };
}

function resourcePart(b: ContentBlock): McpResultPart | null {
  const r = isJsonObject(b.resource) ? b.resource : {};
  if (!isString(r.uri)) return null;
  return { kind: 'resource', uri: r.uri, text: isString(r.text) ? r.text : null };
}

const CONTENT_PARSERS = new Map<string, (b: ContentBlock) => McpResultPart | null>(
  Object.entries({
    text: (b) => (isString(b.text) ? textPart(b.text) : null),
    image: imagePart,
    resource: resourcePart,
    resource_link: (b) => (isString(b.uri) ? { kind: 'resource', uri: b.uri, text: null } : null),
  } satisfies Record<string, (b: ContentBlock) => McpResultPart | null>),
);

function contentPart(block: JsonValue): McpResultPart | null {
  if (!isJsonObject(block)) return null;
  const b: ContentBlock = block;
  const parse = isString(b.type) ? CONTENT_PARSERS.get(b.type) : undefined;
  return parse ? parse(b) : null;
}

function durationFromMeta(meta: JsonValue | undefined): number | null {
  if (!isJsonObject(meta)) return null;
  for (const [key, value] of Object.entries(meta)) {
    if (/durationms$/i.test(key) && isNumber(value) && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

/**
 * The tool output as an MCP result, or null when it is not one (plain text,
 * other JSON): callers then show the output as it is.
 */
export function parseMcpResult(output: string | undefined): McpResult | null {
  if (!output) return null;
  const trimmed = output.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  let value: JsonValue;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const envelope = Array.isArray(value) ? { content: value } : value;
  if (!isJsonObject(envelope) || !Array.isArray(envelope.content)) return null;
  const parts = envelope.content.map(contentPart);
  // Not an MCP envelope if any block is unrecognized: show the raw output instead.
  if (!parts.every((p: McpResultPart | null): p is McpResultPart => p !== null)) return null;
  const structured = envelope.structuredContent ?? envelope.structured_content ?? null;
  return {
    parts,
    isError: envelope.isError === true || envelope.is_error === true,
    structured,
    durationMs: durationFromMeta(envelope._meta),
  };
}

/** First non-empty line of the result's text, for the collapsed preview. */
export function mcpResultPreview(result: McpResult, max = MAX_PREVIEW_CHARS): string | null {
  for (const part of result.parts) {
    if (part.kind === 'text') {
      const line = firstLine(part.text, max);
      if (line) return line;
    }
    if (part.kind === 'image') return `[${part.mimeType}]`;
    if (part.kind === 'resource') return part.uri;
  }
  return null;
}

export function formatDurationMs(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`;
}

function firstLine(text: string, max: number): string | null {
  const line = text
    .split('\n')
    .find((l) => l.trim())
    ?.trim()
    .replace(/^#+\s*/, '');
  if (!line) return null;
  return line.length > max ? line.slice(0, max) + '…' : line;
}
