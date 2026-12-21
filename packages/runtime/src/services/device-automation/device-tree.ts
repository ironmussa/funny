/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Pure parser for Android `uiautomator dump` XML. Produces a compact,
 * ref-annotated tree (`@e1`, `@e2`, …) with center tap coordinates so agents
 * can act on UI elements without guessing pixels.
 */

export interface DeviceUiRef {
  ref: string;
  x: number;
  y: number;
  bounds: string;
  label: string;
  className: string;
  resourceId?: string;
}

export interface ParsedDeviceTree {
  text: string;
  refs: Map<string, DeviceUiRef>;
  truncated: boolean;
}

const ATTR_RE = /([\w:-]+)="([^"]*)"/g;
const BOUNDS_RE = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/;

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(tagBody: string): Map<string, string> {
  const attrs = new Map<string, string>();
  ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_RE.exec(tagBody)) !== null) {
    attrs.set(match[1], decodeXmlEntities(match[2]));
  }
  return attrs;
}

function parseBoundsCenter(bounds: string | undefined): { x: number; y: number } | null {
  if (!bounds) return null;
  const match = BOUNDS_RE.exec(bounds);
  if (!match) return null;
  const x1 = Number(match[1]);
  const y1 = Number(match[2]);
  const x2 = Number(match[3]);
  const y2 = Number(match[4]);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
}

function shortClass(className: string): string {
  const idx = className.lastIndexOf('.');
  return idx >= 0 ? className.slice(idx + 1) : className;
}

function shortResourceId(resourceId: string): string {
  const idx = resourceId.indexOf(':id/');
  return idx >= 0 ? resourceId.slice(idx + 4) : resourceId;
}

function isInteractive(attrs: ReadonlyMap<string, string>): boolean {
  return (
    attrs.get('clickable') === 'true' ||
    attrs.get('long-clickable') === 'true' ||
    attrs.get('checkable') === 'true' ||
    attrs.get('scrollable') === 'true' ||
    attrs.get('focusable') === 'true'
  );
}

function nodeLabel(attrs: ReadonlyMap<string, string>): string {
  return (attrs.get('text') || attrs.get('content-desc') || '').trim();
}

function nodeFlags(attrs: ReadonlyMap<string, string>): string[] {
  const checks: ReadonlyArray<readonly [string, string, string]> = [
    ['clickable', 'true', 'clickable'],
    ['scrollable', 'true', 'scrollable'],
    ['checked', 'true', 'checked'],
    ['enabled', 'false', 'disabled'],
  ];
  return checks.flatMap(([key, expected, flag]) => (attrs.get(key) === expected ? [flag] : []));
}

function formatNodeLine(
  ref: string | null,
  attrs: ReadonlyMap<string, string>,
  center: { x: number; y: number } | null,
): string {
  const label = nodeLabel(attrs);
  const resourceId = attrs.get('resource-id');
  const flags = nodeFlags(attrs);
  return [
    ref,
    shortClass(attrs.get('class') || 'View'),
    label ? JSON.stringify(label.slice(0, 80)) : null,
    resourceId ? `id=${shortResourceId(resourceId)}` : null,
    flags.length > 0 ? `[${flags.join(',')}]` : null,
    center ? `(${center.x},${center.y})` : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' ');
}

function createUiRef(
  ref: string,
  attrs: ReadonlyMap<string, string>,
  bounds: string,
  center: { x: number; y: number },
  label: string,
): DeviceUiRef {
  const resourceId = attrs.get('resource-id');
  const className = shortClass(attrs.get('class') ?? 'View');
  return {
    ref,
    x: center.x,
    y: center.y,
    bounds,
    label: label || shortResourceId(resourceId ?? '') || className,
    className,
    resourceId: resourceId || undefined,
  };
}

/**
 * Parse Android `uiautomator dump` XML into a ref-annotated text summary.
 * When `interactiveOnly` is true (default), includes interactive elements and
 * non-empty text/content-desc nodes so the agent sees both controls and labels.
 */
export function parseUiAutomatorXml(
  xml: string,
  options: { interactiveOnly?: boolean; maxChars?: number } = {},
): ParsedDeviceTree {
  const interactiveOnly = options.interactiveOnly !== false;
  const maxChars = options.maxChars ?? 30_000;
  const refs = new Map<string, DeviceUiRef>();
  const lines: string[] = [];
  let charCount = 0;
  let truncated = false;

  const nodeTagRe = /<node\s+([^>]+?)\/?\s*>/g;
  let match: RegExpExecArray | null;
  while ((match = nodeTagRe.exec(xml)) !== null) {
    const attrs = parseAttributes(match[1]);
    const interactive = isInteractive(attrs);
    const label = nodeLabel(attrs);
    if (interactiveOnly && !interactive && !label) continue;

    const bounds = attrs.get('bounds') ?? '';
    const center = parseBoundsCenter(bounds);
    let ref: string | null = null;
    if (center && (interactive || label)) {
      ref = `@e${refs.size + 1}`;
      refs.set(ref, createUiRef(ref, attrs, bounds, center, label));
    }

    const line = formatNodeLine(ref, attrs, center);
    if (charCount + line.length + 1 > maxChars) {
      truncated = true;
      break;
    }
    lines.push(line);
    charCount += line.length + 1;
  }

  return { text: lines.length > 0 ? lines.join('\n') : '(no UI nodes found)', refs, truncated };
}
