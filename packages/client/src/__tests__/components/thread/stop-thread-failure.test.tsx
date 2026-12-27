/** Issue #816: a stop that fails tells the user, wherever it was asked. */
import { beforeEach, describe, expect, spyOn, test, vi, mock } from 'bun:test';

import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

const mocks = (() => ({ stopThread: vi.fn(), toastError: vi.fn() }))();

mock.module('@/lib/api', () => ({ api: { stopThread: mocks.stopThread } }));
mock.module('@/components/ui/toast', () => ({
  toast: { error: mocks.toastError, info: vi.fn(), success: vi.fn() },
}));

import { StopThreadMenuItem } from '@/components/thread/StopThreadMenuItem';
import { useThreadHandlers } from '@/components/thread/use-thread-handlers';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import i18n from '@/i18n/config';
import { createClientLogger } from '@/lib/client-logger';
import type { ThreadCore } from '@/stores/thread-context';

const timeout = { type: 'INTERNAL', message: 'The server did not answer in time.' };
const STOP_FAILED = 'Could not stop the thread. It may still be running. Please try again.';

beforeEach(async () => {
  mocks.stopThread.mockReset();
  mocks.toastError.mockReset();
  await i18n.changeLanguage('en');
});

describe('the Stop button of a thread', () => {
  async function stop() {
    // SAFETY: handleStop reads only the thread's id.
    const thread = { id: 't1' } as ThreadCore;
    const { result } = renderHook(() =>
      useThreadHandlers({
        activeThreadRef: { current: thread },
        sendingRef: { current: false },
        streamRef: { current: null },
      }),
    );
    await act(() => result.current.handleStop());
  }

  test('a failed stop shows an error and is logged', async () => {
    // One logger per namespace: this is the instance the handler uses.
    const logError = spyOn(createClientLogger('ThreadChatHandlers'), 'error');
    mocks.stopThread.mockReturnValue(errAsync(timeout));
    await stop();
    expect(mocks.stopThread).toHaveBeenCalledWith('t1');
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError.mock.calls[0][0]).toBe(STOP_FAILED);
    expect(logError).toHaveBeenCalledWith(
      'stopThread failed',
      expect.objectContaining({ threadId: 't1' }),
    );
  });

  test('a stop that worked shows no error', async () => {
    mocks.stopThread.mockReturnValue(okAsync({ ok: true }));
    await stop();
    expect(mocks.stopThread).toHaveBeenCalledWith('t1');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});

describe('the Stop item of a thread menu', () => {
  async function clickStop() {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <StopThreadMenuItem threadId="t1" />
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem'));
    });
  }

  test('a failed stop shows an error', async () => {
    mocks.stopThread.mockReturnValue(errAsync(timeout));
    await clickStop();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError.mock.calls[0][0]).toBe(STOP_FAILED);
  });

  test('a stop that worked shows no error', async () => {
    mocks.stopThread.mockReturnValue(okAsync({ ok: true }));
    await clickStop();
    expect(mocks.stopThread).toHaveBeenCalledWith('t1');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});
