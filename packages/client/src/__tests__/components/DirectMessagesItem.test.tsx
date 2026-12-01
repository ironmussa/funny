/**
 * The ⋮ switch that lets messages from the owner's other threads through
 * (openspec thread-to-thread-messages): the owner only, off by default.
 */
import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { Thread } from '@funny/shared';
import { fireEvent, render, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const mocks = (() => ({
  thread: undefined as Partial<Thread> | undefined,
  self: 'owner',
  setDirect: vi.fn(() => okAsync(undefined)),
}))();

mock.module('@/data/threads/hooks', () => ({ useThreadById: () => mocks.thread }));
mock.module('@/data/threads/actions', () => ({
  setThreadDirectMessages: (...args: unknown[]) => mocks.setDirect(...(args as [])),
}));
mock.module('@/stores/auth-store', () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) =>
    select({ user: { id: mocks.self } }),
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}));

import { DirectMessagesItem } from '@/components/thread/header/DirectMessagesItem';
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu';

function renderItem() {
  return render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <DirectMessagesItem threadId="t1" />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

beforeEach(() => {
  mocks.setDirect.mockClear();
  mocks.self = 'owner';
  mocks.thread = { id: 't1', userId: 'owner' };
});

describe('DirectMessagesItem', () => {
  test('off by default; turning it on lets messages through', () => {
    renderItem();
    const item = screen.getByTestId('header-menu-direct-thread-messages');
    expect(item.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(item);
    expect(mocks.setDirect).toHaveBeenCalledWith('t1', true);
  });

  test('a sharee does not see it', () => {
    mocks.self = 'sharee';
    renderItem();
    expect(screen.queryByTestId('header-menu-direct-thread-messages')).toBeNull();
  });
});
