import { describe, expect, test } from 'bun:test';

import { boardOverlayOf, centerContentOf } from '@/lib/views/center-layout';
import { type ViewInputs, resolveActiveView } from '@/lib/views/registry';

const view = (patch: Partial<ViewInputs> = {}) =>
  resolveActiveView({
    analyticsOpen: false,
    artifactsOpen: false,
    codeToursOpen: false,
    testRunnerOpen: false,
    automationInboxOpen: false,
    addProjectOpen: false,
    liveColumnsOpen: false,
    allThreadsOpen: false,
    workflowsOpen: false,
    externalClaudeSessionId: null,
    leftView: { view: 'threads', fillsWindow: false },
    ...patch,
  });

describe('boardOverlayOf', () => {
  test('a view that is not a board draws no board', () => {
    expect(boardOverlayOf(view(), 'threads')).toEqual({
      overlayBoard: null,
      boardFillingWindow: null,
      threadInPopup: false,
      boardCoversCenter: false,
    });
  });

  test('a board with no thread open from it fills the window and covers the center', () => {
    const kanban = view({ leftView: { view: 'kanban', fillsWindow: true } });
    expect(boardOverlayOf(kanban, 'kanban')).toEqual({
      overlayBoard: 'kanban',
      boardFillingWindow: 'kanban',
      threadInPopup: false,
      boardCoversCenter: true,
    });
  });

  test.each(['kanban', 'factory'] as const)(
    'a thread opened from %s shows in a popup, and the board keeps the window',
    (board) => {
      const active = view({ leftView: { view: board, fillsWindow: false } });
      expect(boardOverlayOf(active, board)).toEqual({
        overlayBoard: board,
        boardFillingWindow: board,
        threadInPopup: true,
        boardCoversCenter: true,
      });
    },
  );

  test('the inbox beside a thread opened from it is drawn over the navigator only', () => {
    const inbox = view({ leftView: { view: 'inbox', fillsWindow: false } });
    expect(boardOverlayOf(inbox, 'inbox')).toEqual({
      overlayBoard: 'inbox',
      boardFillingWindow: null,
      threadInPopup: false,
      boardCoversCenter: false,
    });
  });

  test('a board view whose board is not the left view draws no board', () => {
    const kanban = view({ leftView: { view: 'kanban', fillsWindow: false } });
    expect(boardOverlayOf(kanban, 'threads').overlayBoard).toBeNull();
  });
});

describe('centerContentOf', () => {
  test('a single view is drawn over the center', () => {
    expect(centerContentOf(view({ analyticsOpen: true }), false)).toBe('overlay');
  });

  test('the tests are drawn over the center of a view that accepts them', () => {
    expect(centerContentOf(view({ testRunnerOpen: true }), false)).toBe('overlay');
  });

  test('the grid fills the center while it is shown', () => {
    expect(centerContentOf(view({ liveColumnsOpen: true }), true)).toBe('grid');
  });

  test('a thread in a popup over its board leaves the center empty', () => {
    const kanban = view({ leftView: { view: 'kanban', fillsWindow: false } });
    expect(centerContentOf(kanban, false, true)).toBe('popup');
  });

  test('a run with no thread takes the center beside the inbox', () => {
    const leftView = { view: 'inbox', fillsWindow: false, runId: 'r1' } as const;
    const inbox = view({ automationInboxOpen: true, leftView });
    expect(boardOverlayOf(inbox, 'inbox').boardFillingWindow).toBeNull();
    expect(centerContentOf(inbox, false, false, 'r1')).toBe('run');
  });

  test('otherwise the center is the open thread', () => {
    expect(centerContentOf(view(), false)).toBe('thread');
  });
});
