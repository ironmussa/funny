/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: value-object
 * @domain layer: domain
 *
 * An agent-desktop snapshot tree as compact text for the model, plus the
 * label of every ref in it (for the activity the user watches). Pure.
 *
 * One line per meaningful node: `- button "7" [ref=@s1:e6] value="15" (focused)`.
 * A nameless node with no ref and no value (layout wrappers) prints no line;
 * its children take its depth.
 */

import type { DesktopNode } from './desktop-schemas.js';

export type { DesktopNode };

export interface RefLabel {
  role: string;
  name?: string;
}

export interface RenderedTree {
  text: string;
  refs: Map<string, RefLabel>;
  truncated: boolean;
}

/** Actions every focusable node has: listing them is noise. */
const IMPLIED_ACTIONS = new Set(['SetFocus']);

function quote(value: string, max = 120): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return JSON.stringify(flat.length > max ? `${flat.slice(0, max)}…` : flat);
}

/** Whether a node's value is worth printing: absent and empty values are not. */
function hasValue(value: string | null | undefined): value is string {
  return value != null && value !== '';
}

/** What names the node: its role, its name and its ref. */
function identityParts(node: DesktopNode, name: string): string[] {
  const parts = [node.role ?? 'node'];
  if (name) parts.push(quote(name));
  if (node.ref_id) parts.push(`[ref=${node.ref_id}]`);
  return parts;
}

/** The node's value and its states. */
function stateParts(node: DesktopNode): string[] {
  const parts: string[] = [];
  if (hasValue(node.value)) parts.push(`value=${quote(node.value, 200)}`);
  if (node.states?.length) parts.push(`(${node.states.join(', ')})`);
  return parts;
}

/** The actions of a node with a ref, without the implied ones. */
function actionParts(node: DesktopNode): string[] {
  if (!node.ref_id) return [];
  const actions = (node.available_actions ?? []).filter((a) => !IMPLIED_ACTIONS.has(a));
  return actions.length ? [`{${actions.join(', ')}}`] : [];
}

/** How many children the snapshot left out below the node. */
function hiddenChildrenParts(node: DesktopNode): string[] {
  if (!node.children_count) return [];
  return node.children?.length ? [] : [`… ${node.children_count} children`];
}

function lineFor(node: DesktopNode): string | null {
  const name = node.name?.trim() || '';
  if (!name && !node.ref_id && !hasValue(node.value)) return null;
  return [
    ...identityParts(node, name),
    ...stateParts(node),
    ...actionParts(node),
    ...hiddenChildrenParts(node),
  ].join(' ');
}

/** Render a snapshot tree, at most `maxChars` characters of text. */
export function renderTree(root: DesktopNode | undefined, maxChars: number): RenderedTree {
  const refs = new Map<string, RefLabel>();
  const lines: string[] = [];
  let size = 0;
  let truncated = false;

  const visit = (node: DesktopNode, depth: number) => {
    if (node.ref_id) {
      const label: RefLabel = { role: node.role ?? 'node' };
      const name = node.name?.trim();
      if (name) label.name = name;
      refs.set(node.ref_id, label);
    }
    const line = lineFor(node);
    let childDepth = depth;
    if (line !== null) {
      const text = `${'  '.repeat(depth)}- ${line}`;
      if (!truncated && size + text.length + 1 <= maxChars) {
        lines.push(text);
        size += text.length + 1;
      } else {
        truncated = true;
      }
      childDepth = depth + 1;
    }
    for (const child of node.children ?? []) visit(child, childDepth);
  };

  if (root) visit(root, 0);
  if (truncated) {
    lines.push(
      '[truncated: scope the snapshot with windowId, root=<ref> or a smaller maxDepth, or use desktop_find]',
    );
  }
  return { text: lines.join('\n'), refs, truncated };
}

/** Whether a node or one of its descendants shows something: a ref, a name or a value. */
function showsContent(node: DesktopNode): boolean {
  if (node.ref_id || node.name?.trim() || hasValue(node.value)) return true;
  return (node.children ?? []).some(showsContent);
}

/**
 * Whether the window hosts web content it does not expose: it has `document`
 * nodes and every one of them is empty. A Chromium browser or Electron app
 * does that while its renderer accessibility is off (Chrome on Windows keeps
 * it off for UI Automation clients): its own toolbar and tabs have refs, the
 * page has none.
 */
export function hasHiddenWebContent(root: DesktopNode | undefined): boolean {
  const documents: DesktopNode[] = [];
  const collect = (node: DesktopNode) => {
    if (node.role === 'document') documents.push(node);
    else for (const child of node.children ?? []) collect(child);
  };
  if (root) collect(root);
  return documents.length > 0 && !documents.some((d) => (d.children ?? []).some(showsContent));
}

/** The snapshot id a qualified ref belongs to (`@<snapshot>:eN`), or null. */
export function snapshotIdOf(ref: string): string | null {
  return /^@([A-Za-z0-9]+):e\d+$/.exec(ref)?.[1] ?? null;
}

/** "button "7"" — how the activity names the element an action targeted. */
export function describeRef(label: RefLabel | undefined, ref: string): string {
  if (!label) return ref;
  return label.name ? `${label.role} ${quote(label.name, 60)}` : label.role;
}
