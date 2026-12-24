/**
 * The sender chip of a message another thread delivered (openspec
 * thread-to-thread-messages), and the one helper that reads the author marker.
 */
import { describe, expect, test, mock } from 'bun:test';

import {
  deliveryAuthor,
  FACTORY_AUTHOR,
  threadAuthor,
  threadOfAuthor,
} from '@funny/shared/contracts/thread-messages';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

mock.module('@/data/thread-messages/hooks', () => ({
  useThreadMessageSender: (id: string) =>
    id === 'known' ? { id: 'known', title: 'Fix the graph', projectId: 'p1' } : undefined,
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string, vars?: Record<string, unknown>) =>
      (fallback ?? _key).replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? '')),
  }),
}));

import { FromFactoryChip, FromThreadChip } from '@/components/thread/FromThreadChip';
import { UserMessageRenderer } from '@/components/thread/MemoizedMessageList.renderers';

describe('thread author marker', () => {
  test('round-trips a thread id and ignores any other author', () => {
    expect(threadOfAuthor(threadAuthor('abc'))).toBe('abc');
    expect(threadOfAuthor('Claude Code')).toBeNull();
    expect(threadOfAuthor('thread:')).toBeNull();
    expect(threadOfAuthor(undefined)).toBeNull();
  });
});

describe('FromThreadChip', () => {
  test('names the sending thread and links to it', () => {
    render(
      <MemoryRouter>
        <FromThreadChip threadId="known" />
      </MemoryRouter>,
    );
    const chip = screen.getByTestId('from-thread-chip-known');
    expect(chip.textContent).toBe('From thread Fix the graph');
    expect(chip.getAttribute('href')).toContain('/threads?thread=known');
  });

  test('an unknown sender is named by the title the server gave, without a link', () => {
    render(
      <MemoryRouter>
        <FromThreadChip threadId="gone" fallbackTitle="Old thread" />
      </MemoryRouter>,
    );
    const chip = screen.getByTestId('from-thread-chip-gone');
    expect(chip.textContent).toBe('From thread Old thread');
    expect(chip.getAttribute('href')).toBeNull();
  });
});

// openspec project-orchestrator-tools, 5.4: the factory's wake is the factory's, not a thread's.
describe("the factory's wake", () => {
  test('is saved with the factory author, never as a thread', () => {
    expect(deliveryAuthor({ fromThreadId: 't1', source: 'factory' })).toBe(FACTORY_AUTHOR);
    expect(threadOfAuthor(FACTORY_AUTHOR)).toBeNull();
    expect(deliveryAuthor({ fromThreadId: 't1' })).toBe(threadAuthor('t1'));
  });

  test('is shown as from the factory', () => {
    render(<FromFactoryChip />);
    expect(screen.getByTestId('message-from-factory')).toHaveTextContent('From the factory');
  });
});

describe('the sender line of a stuck user card', () => {
  // The card sticks to the top while the rows scroll beneath: they showed through the line.
  test.each([threadAuthor('known'), FACTORY_AUTHOR])('is opaque for %s', (author) => {
    render(
      <MemoryRouter>
        <UserMessageRenderer
          item={{ type: 'message', msg: { id: 'm1', role: 'user', content: 'Hi', author } }}
          onOpenLightbox={() => {}}
          scrollToUserMessagePosition={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('user-message-sender')).toHaveClass('bg-background');
  });
});
