import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import type { Thread } from '@funny/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import {
  openThreadInGrid,
  useGridColumnFocus,
  useGridThreadOpener,
} from '@/components/live-columns/grid-thread-opener';
import { ThreadItem } from '@/components/sidebar/ThreadItem';
import { buildThread } from '@/data/threads/testing';
import { useThreadStore } from '@/stores/thread-store';

import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const THREAD_ID = 'thread-1';

type Prompt = 'editable' | 'inert' | 'none';

/** What the column's conversation shows: its message list, and its prompt or none. */
let conversationPrompt: Prompt = 'editable';

// The column's conversation, header and search bar are out of scope: the
// column's own focus handling is what the thread list reaches.
mock.module('@/components/thread/ThreadConversation', () => ({
  ThreadConversation: () => (
    <div>
      <div data-reveal-scroller="" tabIndex={-1} data-testid="column-messages" />
      {conversationPrompt !== 'none' && (
        <div
          data-testid="prompt-editor"
          contentEditable={conversationPrompt === 'editable'}
          suppressContentEditableWarning
          tabIndex={0}
        />
      )}
    </div>
  ),
}));
mock.module('@/components/thread/ProjectHeader', () => ({ ProjectHeader: () => null }));
mock.module('@/components/thread/ThreadSearchBar', () => ({ ThreadSearchBar: () => null }));

const { ThreadColumn } = await import('@/components/live-columns/ThreadColumn');

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id: THREAD_ID,
    projectId: '',
    isScratch: true,
    title: 'Selected thread',
    status: 'completed',
    ...overrides,
  });
}

/** The selected sidebar row, the column of its thread, and a control elsewhere holding focus. */
function renderSelectedRow(prompt: Prompt, loading = false) {
  conversationPrompt = prompt;
  useThreadStore.setState((s) => ({
    threadDataById: loading
      ? {}
      : { ...s.threadDataById, [THREAD_ID]: { ...makeThread(), messages: [] } as never },
  }));
  renderWithProviders(
    <>
      <button type="button" data-testid="elsewhere">
        elsewhere
      </button>
      <ThreadItem
        thread={makeThread()}
        projectPath=""
        isSelected
        onSelect={() => {
          openThreadInGrid(THREAD_ID);
        }}
      />
      <ThreadColumn threadId={THREAD_ID} cellIndex={0} />
    </>,
  );
  const elsewhere = screen.getByTestId('elsewhere');
  act(() => elsewhere.focus());
  expect(document.activeElement).toBe(elsewhere);
}

describe('clicking the already-selected thread row', () => {
  beforeEach(() => {
    // The column registers for live updates; no runner here.
    useThreadStore.setState({ registerLiveThread: async () => {}, unregisterLiveThread: () => {} });
    // The grid's opener: an already open thread stays put and asks its column for focus.
    useGridThreadOpener.getState().setOpen((threadId) => {
      useGridColumnFocus.getState().requestFocus(threadId);
    });
  });

  afterEach(() => {
    useGridThreadOpener.getState().setOpen(null);
    useGridColumnFocus.setState({ request: null });
    useThreadStore.setState({ threadDataById: {} });
  });

  test('moves focus back to the thread’s prompt', async () => {
    renderSelectedRow('editable');

    fireEvent.click(screen.getByTestId(`thread-item-${THREAD_ID}`));

    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('prompt-editor')));
  });

  test('Enter on the selected row moves focus back to the prompt', async () => {
    renderSelectedRow('editable');

    fireEvent.keyDown(screen.getByTestId(`thread-item-${THREAD_ID}`), { key: 'Enter' });

    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('prompt-editor')));
  });

  test('focuses the message list when the thread shows no prompt', async () => {
    renderSelectedRow('none');

    fireEvent.click(screen.getByTestId(`thread-item-${THREAD_ID}`));

    await waitFor(
      () => expect(document.activeElement).toBe(screen.getByTestId('column-messages')),
      { timeout: 2500 },
    );
    expect(useGridColumnFocus.getState().request).toBeNull();
  });

  test('focuses the message list at once when the prompt is shown but not editable', async () => {
    renderSelectedRow('inert');

    fireEvent.click(screen.getByTestId(`thread-item-${THREAD_ID}`));

    await waitFor(
      () => expect(document.activeElement).toBe(screen.getByTestId('column-messages')),
      { timeout: 300 },
    );
  });

  test('leaves focus alone while the thread is still loading', async () => {
    renderSelectedRow('editable', true);
    const elsewhere = screen.getByTestId('elsewhere');

    fireEvent.click(screen.getByTestId(`thread-item-${THREAD_ID}`));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(document.activeElement).toBe(elsewhere);
    // The request waits for the column to load.
    expect(useGridColumnFocus.getState().request?.threadId).toBe(THREAD_ID);
  });
});
