/**
 * What the app shell draws in the center for the active view (openspec
 * `composed-views`): pure, so the shell only renders what these decide.
 */
import type { LeftView } from '@/lib/left-view';

import { type ActiveView, type BoardViewId, boardViewOf } from './registry';

export interface BoardOverlayLayout {
  /** The board drawn over the window, if any. */
  overlayBoard: BoardViewId | null;
  /** The board that fills the navigator and the center (no thread open from it). */
  boardFillingWindow: BoardViewId | null;
  /** Whether the board hides the center, so the thread under it is covered. */
  boardCoversCenter: boolean;
}

/**
 * The board drawn over the window: the active board view filling it, or the
 * board beside a thread opened from it (`?left=<view>`), over the navigator only.
 */
export function boardOverlayOf(view: ActiveView, leftView: LeftView): BoardOverlayLayout {
  const board = boardViewOf(view);
  if (!board) return { overlayBoard: null, boardFillingWindow: null, boardCoversCenter: false };
  if (view.boardFillsWindow) {
    return { overlayBoard: board, boardFillingWindow: board, boardCoversCenter: true };
  }
  return {
    overlayBoard: leftView === board ? board : null,
    boardFillingWindow: null,
    boardCoversCenter: false,
  };
}

/** What fills the center: a single view (or the tests) over it, else the grid, else the open thread. */
export type CenterContentKind = 'overlay' | 'grid' | 'thread';

export function centerContentOf(view: ActiveView, gridOpen: boolean): CenterContentKind {
  if (view.def.kind === 'single' || view.testsInCenter) return 'overlay';
  return gridOpen ? 'grid' : 'thread';
}
