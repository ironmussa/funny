/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The screen of an Android device as an agent reads it: a compact list with refs
 * (`@e1`, `@e2`, …) and center tap coordinates, so it can act on UI elements
 * without guessing pixels. The same list whoever read the screen: the device
 * engine's nodes, or the XML of `uiautomator dump`.
 */

/** What the list needs of one accessibility node. */
export interface DeviceUiNode {
  className: string;
  label: string;
  resourceId?: string;
  clickable: boolean;
  scrollable: boolean;
  checked: boolean;
  enabled: boolean;
  /** It can be long-pressed, checked or focused, which the list does not name. */
  otherwiseInteractive: boolean;
  rect: { x1: number; y1: number; x2: number; y2: number } | null;
}

export interface DeviceUiRef {
  ref: string;
  x: number;
  y: number;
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

function parseBounds(bounds: string | undefined): DeviceUiNode['rect'] {
  const match = BOUNDS_RE.exec(bounds ?? '');
  if (!match) return null;
  const [x1, y1, x2, y2] = match.slice(1).map(Number);
  return { x1, y1, x2, y2 };
}

function centerOf(rect: DeviceUiNode['rect']): { x: number; y: number } | null {
  if (!rect || rect.x2 <= rect.x1 || rect.y2 <= rect.y1) return null;
  return { x: Math.round((rect.x1 + rect.x2) / 2), y: Math.round((rect.y1 + rect.y2) / 2) };
}

function shortClass(className: string): string {
  const idx = className.lastIndexOf('.');
  return idx >= 0 ? className.slice(idx + 1) : className;
}

function shortResourceId(resourceId: string): string {
  const idx = resourceId.indexOf(':id/');
  return idx >= 0 ? resourceId.slice(idx + 4) : resourceId;
}

function nodeFlags(node: DeviceUiNode): string[] {
  return [
    node.clickable && 'clickable',
    node.scrollable && 'scrollable',
    node.checked && 'checked',
    !node.enabled && 'disabled',
  ].filter((flag) => flag !== false);
}

function formatNodeLine(
  ref: string | null,
  node: DeviceUiNode,
  center: { x: number; y: number } | null,
): string {
  const flags = nodeFlags(node);
  return [
    ref,
    shortClass(node.className),
    node.label ? JSON.stringify(node.label.slice(0, 80)) : null,
    node.resourceId ? `id=${shortResourceId(node.resourceId)}` : null,
    flags.length > 0 ? `[${flags.join(',')}]` : null,
    center ? `(${center.x},${center.y})` : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' ');
}

function createUiRef(
  ref: string,
  node: DeviceUiNode,
  center: { x: number; y: number },
): DeviceUiRef {
  const className = shortClass(node.className);
  return {
    ref,
    x: center.x,
    y: center.y,
    label: node.label || shortResourceId(node.resourceId ?? '') || className,
    className,
    resourceId: node.resourceId,
  };
}

/** An agent can act on it or read it: it gets a ref. */
const isNamed = (node: DeviceUiNode): boolean =>
  node.clickable || node.scrollable || node.otherwiseInteractive || node.label !== '';

export interface DeviceTreeOptions {
  interactiveOnly?: boolean;
  maxChars?: number;
}

/**
 * List nodes with refs. When `interactiveOnly` is true (default), interactive
 * elements and labeled nodes, so the agent sees both controls and texts.
 */
export function buildDeviceTree(
  nodes: Iterable<DeviceUiNode>,
  options: DeviceTreeOptions = {},
): ParsedDeviceTree {
  const interactiveOnly = options.interactiveOnly !== false;
  const maxChars = options.maxChars ?? 30_000;
  const refs = new Map<string, DeviceUiRef>();
  const lines: string[] = [];
  let charCount = 0;
  let truncated = false;

  for (const node of nodes) {
    const named = isNamed(node);
    if (interactiveOnly && !named) continue;

    const center = centerOf(node.rect);
    const ref = center && named ? `@e${refs.size + 1}` : null;
    const line = formatNodeLine(ref, node, center);
    if (charCount + line.length + 1 > maxChars) {
      truncated = true;
      break;
    }
    if (ref && center) refs.set(ref, createUiRef(ref, node, center));
    lines.push(line);
    charCount += line.length + 1;
  }

  return { text: lines.join('\n') || '(no UI nodes found)', refs, truncated };
}

function* xmlNodes(xml: string): Generator<DeviceUiNode> {
  for (const [, body] of xml.matchAll(/<node\s+([^>]+?)\/?\s*>/g)) {
    const attrs = parseAttributes(body);
    const is = (name: string) => attrs.get(name) === 'true';
    yield {
      className: attrs.get('class') || 'View',
      label: (attrs.get('text') || attrs.get('content-desc') || '').trim(),
      resourceId: attrs.get('resource-id') || undefined,
      clickable: is('clickable'),
      scrollable: is('scrollable'),
      checked: is('checked'),
      enabled: attrs.get('enabled') !== 'false',
      otherwiseInteractive: is('long-clickable') || is('checkable') || is('focusable'),
      rect: parseBounds(attrs.get('bounds')),
    };
  }
}

/** The list for the XML of `uiautomator dump`. */
export function parseUiAutomatorXml(
  xml: string,
  options: DeviceTreeOptions = {},
): ParsedDeviceTree {
  return buildDeviceTree(xmlNodes(xml), options);
}
