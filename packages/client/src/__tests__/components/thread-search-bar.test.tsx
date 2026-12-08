import { describe, expect, test, vi, mock, spyOn } from 'bun:test';

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { ThreadSearchBar } from '@/components/thread/ThreadSearchBar';
import { api } from '@/lib/api';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('ThreadSearchBar', () => {
  test('removes previous highlights immediately when the query changes', () => {
    const onClearHighlights = vi.fn();

    renderWithProviders(
      <ThreadSearchBar
        variant="floating"
        threadId="thread-1"
        open
        onClose={vi.fn()}
        onNavigateToMessage={vi.fn()}
        onClearHighlights={onClearHighlights}
      />,
    );

    fireEvent.change(screen.getByTestId('thread-search-input'), {
      target: { value: 'no-match' },
    });

    expect(onClearHighlights).toHaveBeenCalledTimes(1);
  });

  test('steps through the occurrences the server counted, without message content', async () => {
    const search = spyOn(api, 'searchThreadMessages').mockImplementation(() =>
      okAsync({
        results: [
          { messageId: 'm1', role: 'assistant', timestamp: 't', matchCount: 2, snippet: 'a' },
          { messageId: 'm2', role: 'user', timestamp: 't', matchCount: 0, snippet: 'b' },
          { messageId: 'm3', role: 'user', timestamp: 't', matchCount: 1, snippet: 'c' },
        ],
      }),
    );
    const onNavigateToMessage = vi.fn();
    try {
      renderWithProviders(
        <ThreadSearchBar
          variant="floating"
          threadId="thread-1"
          open
          onClose={vi.fn()}
          onNavigateToMessage={onNavigateToMessage}
          onClearHighlights={vi.fn()}
        />,
      );

      fireEvent.change(screen.getByTestId('thread-search-input'), {
        target: { value: 'needle' },
      });

      // 2 + 1: the message the server counted 0 in is skipped.
      await waitFor(() =>
        expect(screen.getByTestId('thread-search-count').textContent).toBe('1/3'),
      );
      expect(onNavigateToMessage.mock.calls[0]!.slice(0, 3)).toEqual(['m1', 'needle', 0]);

      fireEvent.click(screen.getByTestId('thread-search-next'));
      fireEvent.click(screen.getByTestId('thread-search-next'));
      expect(onNavigateToMessage.mock.calls.map((c) => c.slice(0, 3))).toEqual([
        ['m1', 'needle', 0],
        ['m1', 'needle', 1],
        ['m3', 'needle', 0],
      ]);
      expect(screen.getByTestId('thread-search-count').textContent).toBe('3/3');
    } finally {
      search.mockRestore();
    }
  });
});
