/**
 * A board's card in the conversation (board-artifacts): its title and the
 * button that opens it in the workbench; a board the viewer cannot read
 * (deleted, share revoked) shows as unavailable instead of failing the stream.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ThreadEvent } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';

import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const boardState = vi.fn();
mock.module('@/data/boards/hooks', () => ({ useBoard: boardState }));
const openTool = vi.fn();
mock.module('@/components/workbench/workbench-controller', () => ({ openTool }));

import { BoardEventCard } from '@/components/board/BoardEventCard';
import { useBoardToolStore } from '@/stores/board-tool-store';

const event: ThreadEvent = {
  id: 'ev-1',
  threadId: 't1',
  type: 'board:created',
  data: JSON.stringify({ artifactId: 'art-1', title: 'Checkout flow' }),
  createdAt: '2026-12-18T10:00:00.000Z',
};

describe('BoardEventCard', () => {
  beforeEach(() => {
    boardState.mockReset();
    openTool.mockReset();
    useBoardToolStore.setState({ boardId: null });
  });

  test('shows the title, and opens the board in the workbench tab', () => {
    boardState.mockReturnValue({ status: 'loading' });
    renderWithProviders(<BoardEventCard event={event} />);
    expect(screen.getByText('Checkout flow')).toBeTruthy();
    fireEvent.click(screen.getByTestId('board-card-open-art-1'));
    expect(useBoardToolStore.getState().boardId).toBe('art-1');
    expect(openTool).toHaveBeenCalledWith('board');
  });

  test('a board the viewer cannot read shows as unavailable', () => {
    boardState.mockReturnValue({ status: 'unavailable' });
    renderWithProviders(<BoardEventCard event={event} />);
    expect(screen.getByTestId('board-unavailable-art-1')).toBeTruthy();
  });
});

describe('Board tool store', () => {
  test('the board opened in the tab is kept for the next page load', () => {
    useBoardToolStore.setState({ boardId: 'art-9' });
    expect(localStorage.getItem('funny:board-tool')).toContain('art-9');
  });
});
