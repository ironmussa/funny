import { isRunnerPromptAuthor } from '@funny/shared';

import { getCachedPrepared, isPretextReady, layoutSync } from '@/hooks/use-pretext';
import { analyzeMarkdown } from '@/lib/markdown-to-plaintext';
import { parseReferencedFiles } from '@/lib/parse-referenced-files';
import { isContinuePrompt, type RenderItem } from '@/lib/render-items';

import type { MessageItem, VirtualRow } from './message-list-rows';

// Close to the gap inside a run of tool cards, so text and cards keep one
// rhythm. The rows that close a turn add their own space below.
export const VIRTUAL_ROW_GAP_PX = 8;

const USER_MESSAGE_ROW_PADDING_PX = 12;
const USER_MESSAGE_CARD_VERTICAL_CHROME_PX = 38;
const USER_MESSAGE_COLLAPSED_TEXT_PX = 48;
const USER_MESSAGE_EXPAND_BUTTON_PX = 20;
// The one line of thumbnails above the bubble (64px) and the gap below it.
const USER_MESSAGE_IMAGES_PX = 72;
// The bubble's widest share of the column, and its horizontal padding.
const USER_MESSAGE_BUBBLE_MAX_SHARE = 0.85;
const USER_MESSAGE_BUBBLE_HORIZONTAL_CHROME_PX = 32;
const USER_MESSAGE_FILE_CHIP_ROW_PX = 28;
// Hover footer (model, mode, time, actions) below the card; it always reserves its height.
const USER_MESSAGE_FOOTER_PX = 28;
const USER_MESSAGE_MIN_ESTIMATE_PX = 100;
// The auto-resume divider that replaces the user card (`AutoResumeMarker`).
const AUTO_RESUME_MARKER_PX = 24;

// A collapsed tool card: one line, its padding and border; and the gap inside a run of them.
const TOOL_CARD_PX = 27;
const TOOL_RUN_GAP_PX = 2;

export interface FontConfig {
  proseFont: string;
  proseLineHeight: number;
  codeLineHeight: number;
}

/**
 * Estimate item height. Message rows use pretext measurements when available,
 * then fall back to conservative estimates until ResizeObserver reports the
 * real row height.
 * containerWidth = 0 means "use flat fallback" (pretext not ready or width unknown).
 */
function estimatePlainTextHeight(text: string, containerWidth: number, fonts?: FontConfig): number {
  const lineHeight = fonts?.proseLineHeight ?? 20;
  if (!text) return lineHeight;

  if (containerWidth > 100 && isPretextReady() && fonts) {
    const prepared = getCachedPrepared(text, fonts.proseFont);
    if (prepared) {
      return layoutSync(prepared, containerWidth, fonts.proseLineHeight).height;
    }
  }

  const approxCharPx = 7;
  const textWidth = Math.max(120, containerWidth);
  return text.split('\n').reduce((height, line) => {
    const visualLines = Math.max(1, Math.ceil((line.length * approxCharPx) / textWidth));
    return height + visualLines * lineHeight;
  }, 0);
}

function estimateUserMessageHeight(msg: any, containerWidth: number, fonts?: FontConfig): number {
  const { files, inlineContent } = parseReferencedFiles(msg.content ?? '');
  const content = inlineContent.trim();
  const cardTextWidth = Math.max(
    120,
    containerWidth * USER_MESSAGE_BUBBLE_MAX_SHARE - USER_MESSAGE_BUBBLE_HORIZONTAL_CHROME_PX,
  );
  const fullTextHeight = estimatePlainTextHeight(content, cardTextWidth, fonts);
  const textHeight = Math.min(fullTextHeight, USER_MESSAGE_COLLAPSED_TEXT_PX);
  const expandButtonHeight =
    fullTextHeight > USER_MESSAGE_COLLAPSED_TEXT_PX ? USER_MESSAGE_EXPAND_BUTTON_PX : 0;

  const imageHeight = msg.images?.length ? USER_MESSAGE_IMAGES_PX : 0;

  const unmentionedFileCount = files.filter(
    (file) => !inlineContent.includes(`@${file.path}`),
  ).length;
  const chipsPerRow = Math.max(1, Math.floor(cardTextWidth / 160));
  const fileChipRows = unmentionedFileCount > 0 ? Math.ceil(unmentionedFileCount / chipsPerRow) : 0;
  const fileChipHeight = fileChipRows * USER_MESSAGE_FILE_CHIP_ROW_PX;

  return Math.max(
    USER_MESSAGE_MIN_ESTIMATE_PX,
    USER_MESSAGE_ROW_PADDING_PX +
      USER_MESSAGE_CARD_VERTICAL_CHROME_PX +
      USER_MESSAGE_FOOTER_PX +
      imageHeight +
      fileChipHeight +
      textHeight +
      expandButtonHeight,
  );
}

function estimateAssistantMessageHeight(
  item: MessageItem,
  containerWidth: number,
  fonts?: FontConfig,
): number {
  const content = item.msg.content?.trim();
  if (content && containerWidth > 100 && isPretextReady() && fonts) {
    const analysis = analyzeMarkdown(content, item.msg.id);
    const prepared = getCachedPrepared(analysis.plainText, fonts.proseFont);
    if (prepared) {
      // Effective text width: container minus avatar(32) + gap(8) + copyBtn(32) + gap(8) + padding(32)
      const textWidth = containerWidth - 112;
      const { height: proseHeight } = layoutSync(prepared, textWidth, fonts.proseLineHeight);
      // Code blocks: monospace lines + padding per block
      const codeHeight =
        analysis.codeBlockLines * fonts.codeLineHeight + analysis.codeBlockCount * 16;
      // Fixed chrome: the row's padding and the margins between its blocks
      const totalHeight = proseHeight + codeHeight + analysis.extraHeightPx + 20;
      return Math.max(totalHeight, 52);
    }
  }
  return 120;
}

function estimateMessageHeight(
  item: Extract<RenderItem, { type: 'message' }>,
  containerWidth: number,
  fonts?: FontConfig,
): number {
  if (item.msg.role !== 'user') return estimateAssistantMessageHeight(item, containerWidth, fonts);
  if (isRunnerPromptAuthor(item.msg.author) || isContinuePrompt(item.msg)) {
    return AUTO_RESUME_MARKER_PX;
  }
  return estimateUserMessageHeight(item.msg, containerWidth, fonts);
}

/** Cards of thread events: one line, or the taller error and worktree cards. */
function threadEventHeight(type: string): number {
  if (type === 'worktree:created') return 140;
  if (type === 'code_tour:updated') return 72;
  if (type === 'sandbox:recovered') return 60;
  return type === 'sandbox:error' || type === 'automation:failed' ? 80 : 32;
}

/** Items whose card has one height, whatever it shows. */
const FIXED_ITEM_HEIGHT_PX: Partial<Record<RenderItem['type'], number>> = {
  toolcall: TOOL_CARD_PX,
  'toolcall-group': TOOL_CARD_PX,
  'compaction-event': 32,
  'workflow-event-group': 32,
};

type FactoryCardItem = Extract<RenderItem, { type: 'factory-card' }>;

function factoryCardHeight(kind: FactoryCardItem['card']['kind']): number {
  if (kind === 'approval-request') return 180;
  return kind === 'proof' ? 140 : 100;
}

function estimateItemHeight(item: RenderItem, containerWidth: number, fonts: FontConfig): number {
  if (item.type === 'message') return estimateMessageHeight(item, containerWidth, fonts);
  if (item.type === 'toolcall-run') return (TOOL_CARD_PX + TOOL_RUN_GAP_PX) * item.items.length;
  if (item.type === 'thread-event') return threadEventHeight(item.event.type);
  if (item.type === 'factory-card') return factoryCardHeight(item.card.kind);
  return FIXED_ITEM_HEIGHT_PX[item.type] ?? 60;
}

function estimateVirtualRowHeight(
  row: VirtualRow | undefined,
  containerWidth: number,
  fonts: FontConfig,
) {
  if (!row) return 60;
  if (row.type === 'session-summary') return 64;
  if (row.type === 'turn-end') return 32;
  if (row.type === 'unseen-divider') return 44;
  return estimateItemHeight(row.item, containerWidth, fonts);
}

/** What an estimate was computed from; a different value means the row needs a new one. */
function getRowEstimateInput(row: VirtualRow | undefined): number {
  if (row?.type !== 'item') return 0;
  if (row.item.type === 'message') return row.item.msg.content?.length ?? 0;
  if (row.item.type === 'toolcall-run') return row.item.items.length;
  return 0;
}

export interface RowEstimateCache {
  estimate: (
    row: VirtualRow | undefined,
    containerWidth: number,
    fonts: FontConfig,
    layoutKey: string,
  ) => number;
}

/**
 * Keeps the estimated height of an unmeasured row the same from one render to
 * the next. The virtualizer asks for every unmeasured row's estimate on each
 * render, and a text estimate changes once pretext has prepared that text. A
 * row above the viewport that changed its estimate moved everything below it,
 * with no scroll correction: the view jumped on the first scroll after the
 * thread opened. An estimate now changes only with the layout or with the
 * row's content.
 */
export function createRowEstimateCache(): RowEstimateCache {
  const entries = new Map<string, { layoutKey: string; input: number; size: number }>();

  return {
    estimate(row, containerWidth, fonts, layoutKey) {
      if (!row) return estimateVirtualRowHeight(row, containerWidth, fonts);

      const input = getRowEstimateInput(row);
      const cached = entries.get(row.key);
      if (cached && cached.layoutKey === layoutKey && cached.input === input) return cached.size;

      const size = estimateVirtualRowHeight(row, containerWidth, fonts);
      entries.set(row.key, { layoutKey, input, size });
      return size;
    },
  };
}
