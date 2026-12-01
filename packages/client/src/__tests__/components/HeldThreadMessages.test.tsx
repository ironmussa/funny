/**
 * Held messages from the owner's other threads (openspec
 * thread-to-thread-messages): each card names its sender and offers send and
 * discard; a failed delivery says why and offers to send again.
 */
import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';
import { fireEvent, render, screen } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { MemoryRouter } from 'react-router-dom';

const mocks = (() => ({
  held: [] as ThreadMessage[] | undefined,
  send: vi.fn(),
  discard: vi.fn(),
  toastError: vi.fn(),
}))();

mock.module('@/data/thread-messages/hooks', () => ({
  useHeldThreadMessages: () => mocks.held,
  useThreadMessageSender: (id: string) =>
    id === 'a' ? { id: 'a', title: 'Sender thread', projectId: 'p1' } : undefined,
}));
mock.module('@/data/thread-messages/actions', () => ({
  sendHeldThreadMessage: (...args: unknown[]) => mocks.send(...args),
  discardHeldThreadMessage: (...args: unknown[]) => mocks.discard(...args),
}));
mock.module('@/lib/toast-error', () => ({ toastError: mocks.toastError }));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, vars?: Record<string, unknown>) =>
      (fallback ?? _key).replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? '')),
  }),
}));

import { HeldThreadMessages } from '@/components/thread/HeldThreadMessages';

const message = (over: Partial<ThreadMessage> = {}): ThreadMessage => ({
  id: 'm1',
  fromThreadId: 'a',
  fromTitle: 'Sender thread',
  toThreadId: 'b',
  content: 'please fix the fallow findings',
  state: 'held',
  failure: null,
  createdAt: '2026-11-30T10:00:00.000Z',
  ...over,
});

function renderHeld() {
  return render(
    <MemoryRouter>
      <HeldThreadMessages threadId="b" />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.send.mockReset();
  mocks.discard.mockReset();
  mocks.toastError.mockReset();
  mocks.held = [message()];
});

describe('HeldThreadMessages', () => {
  test('nothing held: nothing shown', () => {
    mocks.held = [];
    renderHeld();
    expect(screen.queryByTestId('held-thread-messages')).toBeNull();
  });

  test('a held message names its sender with a link and shows its text', () => {
    renderHeld();
    const from = screen.getByTestId('held-thread-message-from-m1');
    expect(from.textContent).toContain('From thread Sender thread');
    expect(from.getAttribute('href')).toContain('/projects/p1/threads/a');
    expect(screen.getByText('please fix the fallow findings')).toBeTruthy();
  });

  test('send delivers it to the agent of this thread', () => {
    mocks.send.mockReturnValue(okAsync(message({ state: 'delivered' })));
    renderHeld();
    fireEvent.click(screen.getByTestId('held-thread-message-send-m1'));
    expect(mocks.send).toHaveBeenCalledWith('b', 'm1');
    expect(mocks.discard).not.toHaveBeenCalled();
  });

  test('discard discards it', () => {
    mocks.discard.mockReturnValue(okAsync(message({ state: 'discarded' })));
    renderHeld();
    fireEvent.click(screen.getByTestId('held-thread-message-discard-m1'));
    expect(mocks.discard).toHaveBeenCalledWith('b', 'm1');
  });

  test('a refused send is shown as an error', async () => {
    mocks.send.mockReturnValue(
      errAsync({ type: 'CONFLICT', message: 'The message was already sent.' }),
    );
    renderHeld();
    fireEvent.click(screen.getByTestId('held-thread-message-send-m1'));
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.toastError).toHaveBeenCalled();
  });

  test('a failed delivery says why and offers to send it again', () => {
    mocks.held = [message({ failure: "Not delivered: the thread's runner is unavailable" })];
    renderHeld();
    expect(screen.getByTestId('held-thread-message-failure-m1').textContent).toContain(
      'runner is unavailable',
    );
    expect(screen.getByTestId('held-thread-message-send-m1').textContent).toBe('Send again');
  });
});
