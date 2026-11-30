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

function lineFor(node: DesktopNode): string | null {
  const name = node.name?.trim() || '';
  const value = node.value ?? null;
  if (!name && !node.ref_id && (value === null || value === '')) return null;
  const parts = [node.role ?? 'node'];
  if (name) parts.push(quote(name));
  if (node.ref_id) parts.push(`[ref=${node.ref_id}]`);
  if (value !== null && value !== '') parts.push(`value=${quote(value, 200)}`);
  if (node.states?.length) parts.push(`(${node.states.join(', ')})`);
  const actions = (node.available_actions ?? []).filter((a) => !IMPLIED_ACTIONS.has(a));
  if (node.ref_id && actions.length) parts.push(`{${actions.join(', ')}}`);
  if (node.children_count && !node.children?.length) {
    parts.push(`… ${node.children_count} children`);
  }
  return parts.join(' ');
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

/** The snapshot id a qualified ref belongs to (`@<snapshot>:eN`), or null. */
export function snapshotIdOf(ref: string): string | null {
  return /^@([A-Za-z0-9]+):e\d+$/.exec(ref)?.[1] ?? null;
}

/** "button "7"" — how the activity names the element an action targeted. */
export function describeRef(label: RefLabel | undefined, ref: string): string {
  if (!label) return ref;
  return label.name ? `${label.role} ${quote(label.name, 60)}` : label.role;
}
