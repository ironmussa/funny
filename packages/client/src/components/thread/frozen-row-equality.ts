import type { RenderItem } from '@/lib/render-items';

import type { VirtualRow } from './message-list-rows';

/**
 * Whether two builds of a row show the same thing. The rows are rebuilt from
 * the messages on every change (each streamed chunk), so a row object is new
 * even when the message, tool call or event behind it is the same one. The
 * frozen list mounts every loaded row: comparing what a row points to, not the
 * row object, lets a chunk re-render the row that changed instead of all of them.
 */
export function sameVirtualRow(a: VirtualRow, b: VirtualRow): boolean {
  if (a === b) return true;
  if (a.key !== b.key) return false;
  if (a.type === 'item') {
    return b.type === 'item' && a.sectionId === b.sectionId && sameRenderItem(a.item, b.item);
  }
  if (a.type === 'session-summary') {
    return (
      b.type === 'session-summary' &&
      a.userItem.msg === b.userItem.msg &&
      a.files === b.files &&
      a.isLastSection === b.isLastSection &&
      sameMap(a.fallbackDiffs, b.fallbackDiffs)
    );
  }
  if (a.type === 'unseen-divider') return b.type === 'unseen-divider';
  return (
    b.type === 'turn-end' &&
    a.userItem.msg === b.userItem.msg &&
    a.startedAt === b.startedAt &&
    a.completedAt === b.completedAt &&
    sameElements(a.messages, b.messages)
  );
}

type ItemOfType<T extends RenderItem['type']> = Extract<RenderItem, { type: T }>;

/** How two items of the same type are compared: by the object each one shows. */
const SAME_ITEM = {
  message: (a, b) => a.msg === b.msg,
  toolcall: (a, b) => a.tc === b.tc,
  'toolcall-group': (a, b) => a.name === b.name && sameElements(a.calls, b.calls),
  'toolcall-run': (a, b) =>
    a.items.length === b.items.length &&
    a.items.every((item, index) => sameRenderItem(item, b.items[index])),
  'thread-event': (a, b) => a.event === b.event,
  'compaction-event': (a, b) => a.event === b.event,
  'workflow-event-group': (a, b) => sameElements(a.events, b.events),
  'factory-card': (a, b) => a.card === b.card,
} satisfies { [T in RenderItem['type']]: (a: ItemOfType<T>, b: ItemOfType<T>) => boolean };

function sameRenderItem(a: RenderItem, b: RenderItem): boolean {
  if (a.type !== b.type) return false;
  // SAFETY: both items have the type `a.type`, the one this comparator is declared for.
  const same = SAME_ITEM[a.type] as (a: RenderItem, b: RenderItem) => boolean;
  return same(a, b);
}

function sameElements(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameMap(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false;
  }
  return true;
}
