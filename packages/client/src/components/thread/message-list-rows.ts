import type { FileDiffSummary } from '@funny/shared';

import {
  buildRenderItemIdIndexMap,
  getItemKey,
  getItemTimestamp,
  isUserCardMessage,
  type RenderItem,
} from '@/lib/render-items';
import type { SessionChanges } from '@/lib/session-changes-from-events';
import { buildToolCallDiffFallbacks } from '@/lib/tool-call-diff-fallbacks';

export type MessageItem = Extract<RenderItem, { type: 'message' }>;

export type VirtualRow =
  | {
      type: 'item';
      key: string;
      item: RenderItem;
      itemIndex: number;
      /** User message id of the turn this row belongs to (hover-reveal of its bar). */
      sectionId?: string;
    }
  | {
      type: 'session-summary';
      key: string;
      userItem: MessageItem;
      files: FileDiffSummary[];
      fallbackDiffs: Map<string, string>;
      isLastSection: boolean;
    }
  | {
      /** End-of-turn bar for a finished section, rendered above the next prompt. */
      type: 'turn-end';
      key: string;
      userItem: MessageItem;
      startedAt?: string;
      completedAt?: string;
      /** Prompt + text replies of the turn (tool cards are not copied). */
      messages: any[];
    }
  | {
      /** The "New" line: what follows was written while the user was not looking. */
      type: 'unseen-divider';
      key: typeof UNSEEN_DIVIDER_KEY;
    };

export const UNSEEN_DIVIDER_KEY = 'unseen-divider';

export function buildVirtualRows(
  groupedItems: RenderItem[],
  sessionChanges?: Map<string, SessionChanges>,
): VirtualRow[] {
  const rows: VirtualRow[] = [];
  let currentUser: MessageItem | null = null;
  let currentSessionItems: RenderItem[] = [];
  /** Index in `rows` of the current session's user-message row. */
  let sectionStart = -1;

  const pickNewer = (
    latest: SessionChanges | undefined,
    candidate: SessionChanges | undefined,
  ): SessionChanges | undefined => {
    if (!candidate) return latest;
    if (!latest || (candidate.createdAt || '') >= (latest.createdAt || '')) return candidate;
    return latest;
  };

  // Match snapshots keyed by the real prompt id, plus any legacy snapshot that
  // was saved under an auto-resume divider's id within the same turn.
  const findSectionChanges = (): SessionChanges | undefined => {
    if (!currentUser || !sessionChanges) return undefined;
    let latest = sessionChanges.get(currentUser.msg.id);
    for (const sectionItem of currentSessionItems) {
      if (sectionItem.type === 'message' && sectionItem.msg.role === 'user') {
        latest = pickNewer(latest, sessionChanges.get(sectionItem.msg.id));
      }
    }
    return latest;
  };

  // The card goes where its snapshot was taken: after the session's items up
  // to the run that produced it. A background job or watcher wakes the agent
  // without a new user message, so the woken run's items land in the same
  // section and must stay below the card, not above it.
  const appendSessionSummary = () => {
    if (!currentUser) return;
    const changes = findSectionChanges();
    if (!changes || changes.files.length === 0) return;
    let insertAt = rows.length;
    if (changes.createdAt) {
      for (let i = sectionStart + 1; i < rows.length; i++) {
        const row = rows[i];
        if (row.type !== 'item') continue;
        const ts = getItemTimestamp(row.item);
        if (ts && ts > changes.createdAt) {
          insertAt = i;
          break;
        }
      }
    }
    rows.splice(insertAt, 0, {
      type: 'session-summary',
      key: `session-summary-${currentUser.msg.id}`,
      userItem: currentUser,
      files: changes.files,
      fallbackDiffs: buildToolCallDiffFallbacks(currentSessionItems, changes.files),
      isLastSection: false,
    });
  };

  // The thread's final turn is summarized by the status tail instead.
  const appendTurnEnd = () => {
    if (!currentUser) return;
    const completedAt = currentSessionItems
      .map(getItemTimestamp)
      .filter(Boolean)
      .reduce<string | undefined>(
        (latest, ts) => (!latest || ts > latest ? ts : latest),
        undefined,
      );
    rows.push({
      type: 'turn-end',
      key: `turn-end-${currentUser.msg.id}`,
      userItem: currentUser,
      startedAt: currentUser.msg.timestamp,
      completedAt,
      messages: [
        currentUser.msg,
        ...currentSessionItems.flatMap((sectionItem) =>
          sectionItem.type === 'message' && sectionItem.msg.role !== 'user'
            ? [sectionItem.msg]
            : [],
        ),
      ],
    });
  };

  groupedItems.forEach((item, itemIndex) => {
    if (item.type === 'message' && isUserCardMessage(item.msg)) {
      appendSessionSummary();
      appendTurnEnd();
      currentUser = item;
      currentSessionItems = [];
      sectionStart = rows.length;
    } else if (currentUser) {
      currentSessionItems.push(item);
    }
    rows.push({
      type: 'item',
      key: getItemKey(item),
      item,
      itemIndex,
      sectionId: currentUser?.msg.id,
    });
  });
  appendSessionSummary();

  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.type === 'session-summary') {
      rows[i] = { ...row, isLastSection: true };
      break;
    }
  }

  return rows;
}

/**
 * The rows with the "New" line before the one that shows the first unseen item.
 * An item with no row of its own (a sub-agent's call, a folded one) is passed
 * over. A group of calls is never split: the line goes before all of it.
 */
export function withUnseenDivider(
  rows: VirtualRow[],
  groupedItems: RenderItem[],
  unseenIds: readonly string[] | undefined,
): VirtualRow[] {
  if (!unseenIds?.length) return rows;
  const itemIndexes = buildRenderItemIdIndexMap(groupedItems);
  const firstShown = unseenIds.find((id) => itemIndexes.has(id));
  if (firstShown === undefined) return rows;
  const itemIndex = itemIndexes.get(firstShown);
  const at = rows.findIndex((row) => row.type === 'item' && row.itemIndex === itemIndex);
  return at === -1
    ? rows
    : rows.toSpliced(at, 0, { type: 'unseen-divider', key: UNSEEN_DIVIDER_KEY });
}

export function getRowSectionId(row: VirtualRow): string | undefined {
  if (row.type === 'unseen-divider') return undefined;
  return row.type === 'item' ? row.sectionId : row.userItem.msg.id;
}

export function buildRowKeyIndexMap(virtualRows: VirtualRow[]) {
  const map = new Map<string, number>();
  virtualRows.forEach((row, index) => map.set(row.key, index));
  return map;
}

export function buildItemIndexMap(groupedItems: RenderItem[], virtualRows: VirtualRow[]) {
  const groupedIdIndexMap = buildRenderItemIdIndexMap(groupedItems);
  const groupedToVirtualIndex = new Map<number, number>();
  virtualRows.forEach((row, virtualIndex) => {
    if (row.type === 'item') groupedToVirtualIndex.set(row.itemIndex, virtualIndex);
  });

  const map = new Map<string, number>();
  groupedIdIndexMap.forEach((groupedIndex, id) => {
    const virtualIndex = groupedToVirtualIndex.get(groupedIndex);
    if (virtualIndex !== undefined) map.set(id, virtualIndex);
  });
  return map;
}
