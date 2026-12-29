/**
 * A link to a funny thread in a message (issue #595): a chip with the thread's
 * title and status, opening the thread inside the app, and the link as written
 * when the thread cannot be read.
 */
import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, ResultAsync } from 'neverthrow';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { mockT } from '../helpers/mock-i18n';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { useGridThreadOpener } from '@/components/live-columns/grid-thread-opener';
import { MessageThreadLink } from '@/components/thread/MessageThreadLink';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { threadsApi } from '@/lib/api/threads';

function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{`${pathname}${search}`}</output>;
}

function renderLink(threadId: string) {
  return render(
    <MemoryRouter initialEntries={['/kanban']}>
      <TooltipProvider delayDuration={0}>
        <MessageThreadLink
          threadId={threadId}
          fallback={<a href={`/threads?thread=${threadId}`}>plain link</a>}
        />
        <Location />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe('MessageThreadLink', () => {
  beforeEach(() => replaceDataLayer(createDataLayer({ userId: null })));
  afterEach(() => vi.restoreAllMocks());

  test('a loaded thread shows its title and status, without reading it again', () => {
    const getThread = vi.spyOn(threadsApi, 'getThread');
    seedProjectThreads({
      p1: [buildThread({ id: 't1', title: 'Fix the graph', status: 'failed' })],
    });

    renderLink('t1');

    const chip = screen.getByTestId('message-thread-link-t1');
    expect(chip.textContent).toBe('Fix the graph');
    expect(chip.getAttribute('aria-label')).toContain('Fix the graph');
    expect(chip.getAttribute('aria-label')).toContain('thread.status.failed');
    expect(chip.getAttribute('target')).toBeNull();
    expect(chip.getAttribute('href')).toBe('/threads?thread=t1');
    // Marked as a chip, so a theme's message-link color does not dim it.
    expect(chip.hasAttribute('data-chip')).toBe(true);
    expect(getThread).not.toHaveBeenCalled();
  });

  test('a thread shows the thread icon, not its status glyph, and it never spins', () => {
    seedProjectThreads({
      p1: [
        buildThread({ id: 't1', title: 'Done', status: 'completed' }),
        buildThread({ id: 't2', title: 'Working', status: 'running' }),
      ],
    });

    renderLink('t1');
    renderLink('t2');

    for (const id of ['t1', 't2']) {
      const chip = screen.getByTestId(`message-thread-link-${id}`);
      expect(chip.querySelector('.lucide-message-square')).not.toBeNull();
      expect(chip.querySelector('.lucide-circle-check, .lucide-check')).toBeNull();
      expect(chip.querySelector('.animate-spin')).toBeNull();
    }
  });

  test('a click opens the thread by client-side navigation', () => {
    seedProjectThreads({ p1: [buildThread({ id: 't1', title: 'Fix the graph' })] });
    renderLink('t1');

    const chip = screen.getByTestId('message-thread-link-t1');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    fireEvent(chip, click);

    expect(click.defaultPrevented).toBe(true);
    expect(screen.getByTestId('location').textContent).toBe('/threads?thread=t1');
  });

  // A navigation to `?thread=t1` does nothing when the URL already names t1, so
  // the grid did not go back to a column the user had scrolled away from.
  test('with the grid shown, every click asks the grid for the thread, without navigating', () => {
    const open = mock((_threadId: string) => {});
    useGridThreadOpener.getState().setOpen(open);
    try {
      seedProjectThreads({ p1: [buildThread({ id: 't1', title: 'Fix the graph' })] });
      renderLink('t1');

      const chip = screen.getByTestId('message-thread-link-t1');
      fireEvent.click(chip);
      fireEvent.click(chip);

      expect(open.mock.calls).toEqual([['t1'], ['t1']]);
      expect(screen.getByTestId('location').textContent).toBe('/kanban');

      fireEvent.click(chip, { ctrlKey: true });
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      useGridThreadOpener.getState().setOpen(null);
    }
  });

  test('a thread not loaded shows its id, then the thread read once', async () => {
    let resolve: (() => void) | undefined;
    const answer = new Promise<void>((done) => {
      resolve = done;
    }).then(() => buildThread({ id: 't2', title: 'Read later', status: 'completed' }));
    const getThread = vi
      .spyOn(threadsApi, 'getThread')
      // SAFETY: the detail response is a Thread plus payload fields the chip does not read.
      .mockReturnValue(ResultAsync.fromSafePromise(answer) as never);

    renderLink('t2');

    expect(screen.getByTestId('message-thread-link-t2').textContent).toBe('t2');
    resolve?.();
    await waitFor(() =>
      expect(screen.getByTestId('message-thread-link-t2').textContent).toBe('Read later'),
    );
    expect(getThread).toHaveBeenCalledTimes(1);
    expect(getThread.mock.calls[0]?.[0]).toBe('t2');
  });

  test('a thread that cannot be read keeps the link as written', async () => {
    vi.spyOn(threadsApi, 'getThread').mockReturnValue(
      errAsync({ type: 'NOT_FOUND', message: 'Thread not found' }),
    );

    renderLink('gone');

    await waitFor(() => expect(screen.getByRole('link', { name: 'plain link' })).toBeTruthy());
    expect(screen.queryByTestId('message-thread-link-gone')).toBeNull();
  });
});
