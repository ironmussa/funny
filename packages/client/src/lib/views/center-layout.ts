/**
 * What the app shell draws in the center for the active view (openspec
 * `composed-views`): pure, so the shell only renders what these decide.
 */
import type { LeftView } from '@/lib/left-view';

import { type ActiveView, type BoardViewId, boardViewOf } from './registry';

export interface BoardOverlayLayout {
  /** The board drawn over the window, if any. */
  overlayBoard: BoardViewId | null;
  /** The board that fills the navigator and the center (no thread open from it, or one in a popup over it). */
  boardFillingWindow: BoardViewId | null;
  /** Whether the open thread is drawn in a popup over the board, not in the center. */
  threadInPopup: boolean;
  /** Whether the board hides the center, so the thread under it is covered. */
  boardCoversCenter: boolean;
}

const NO_BOARD: BoardOverlayLayout = {
  overlayBoard: null,
  boardFillingWindow: null,
  threadInPopup: false,
  boardCoversCenter: false,
};

/**
 * The board drawn over the window: the active board view filling it, or the
 * board of a thread opened from it (`?left=<view>`): still filling the window
 * under the thread's popup (kanban, factory), or over the navigator only (inbox).
 */
export function boardOverlayOf(view: ActiveView, leftView: LeftView): BoardOverlayLayout {
  const board = boardViewOf(view);
  if (!board) return NO_BOARD;
  const threadInPopup =
    !view.boardFillsWindow &&
    leftView === board &&
    view.def.kind === 'composed' &&
    view.def.threadInPopup;
  if (view.boardFillsWindow || threadInPopup) {
    return {
      overlayBoard: board,
      boardFillingWindow: board,
      threadInPopup,
      boardCoversCenter: true,
    };
  }
  return {
    overlayBoard: leftView === board ? board : null,
    boardFillingWindow: null,
    threadInPopup: false,
    boardCoversCenter: false,
  };
}

/**
 * What fills the center: a single view (or the tests) over it, else the grid,
 * else the run with no thread open beside the inbox (`run`), else the open
 * thread, unless that is drawn in a popup over a board (`popup`:
 * the center is empty).
 */
export type CenterContentKind = 'overlay' | 'grid' | 'run' | 'thread' | 'popup';

export function centerContentOf(
  view: ActiveView,
  gridOpen: boolean,
  threadInPopup = false,
  runId?: string,
): CenterContentKind {
  if (threadInPopup) return 'popup';
  if (view.def.kind === 'single' || view.testsInCenter) return 'overlay';
  if (runId && view.def.id === 'inbox') return 'run';
  return gridOpen ? 'grid' : 'thread';
}
