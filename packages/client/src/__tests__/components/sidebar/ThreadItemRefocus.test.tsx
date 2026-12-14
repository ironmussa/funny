import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import type { Thread } from '@funny/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useRef } from 'react';

import {
  openThreadInGrid,
  useGridColumnFocus,
  useGridThreadOpener,
} from '@/components/live-columns/grid-thread-opener';
import { useColumnFocusRequest } from '@/components/live-columns/use-column-focus-request';
import { ThreadItem } from '@/components/sidebar/ThreadItem';
import { buildThread } from '@/data/threads/testing';

import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const THREAD_ID = 'thread-1';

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

type Prompt = 'editable' | 'inert' | 'none';

/** A grid column as the thread list reaches it: its prompt (or none) and its message list. */
function Column({ prompt, loading = false }: { prompt: Prompt; loading?: boolean }) {
  const columnRef = useRef<HTMLDivElement>(null);
  useColumnFocusRequest(columnRef, THREAD_ID, loading);
  if (loading) return <div data-testid="column-loading" />;
  return (
    <div ref={columnRef}>
      <div data-reveal-scroller="" tabIndex={-1} data-testid="column-messages" />
      {prompt !== 'none' && (
        <div
          data-testid="prompt-editor"
          contentEditable={prompt === 'editable'}
          suppressContentEditableWarning
          tabIndex={0}
        />
      )}
    </div>
  );
}

/** The selected sidebar row, the column of its thread, and a control elsewhere holding focus. */
function renderSelectedRow(prompt: Prompt, loading = false) {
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
      <Column prompt={prompt} loading={loading} />
    </>,
  );
  const elsewhere = screen.getByTestId('elsewhere');
  act(() => elsewhere.focus());
  expect(document.activeElement).toBe(elsewhere);
}

describe('clicking the already-selected thread row', () => {
  beforeEach(() => {
    // The grid's opener: an already open thread stays put and asks its column for focus.
    useGridThreadOpener.getState().setOpen((threadId) => {
      useGridColumnFocus.getState().requestFocus(threadId);
    });
  });

  afterEach(() => {
    useGridThreadOpener.getState().setOpen(null);
    useGridColumnFocus.setState({ request: null });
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
