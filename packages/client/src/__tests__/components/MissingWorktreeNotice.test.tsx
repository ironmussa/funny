/**
 * The notice in place of the composer of a thread whose worktree checkout is
 * gone (openspec missing-worktree-state): each state says what happened and
 * offers its actions, the primary first; lost work that cannot be recovered
 * says so; a viewer who is not the owner gets no action.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { WorktreeState } from '@funny/shared/worktree-state';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import en from '@/locales/en/translation.json';

const mocks = (() => ({
  restore: vi.fn(async () => null as null | { message: string; friendlyMessage?: string }),
  continue: vi.fn(async () => null),
  archive: vi.fn(async () => {}),
}))();

mock.module('@/data/worktree-state/actions', () => ({
  restoreWorktree: mocks.restore,
  continueInNewWorktree: mocks.continue,
}));
mock.module('@/stores/thread-store', () => ({
  useThreadStore: { getState: () => ({ archiveThread: mocks.archive }) },
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown> | string) => {
      let node: unknown = en;
      for (const part of key.split('.'))
        node = (node as Record<string, unknown> | undefined)?.[part];
      const text = typeof node === 'string' ? node : typeof vars === 'string' ? vars : key;
      const values = typeof vars === 'object' ? vars : {};
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values[name] ?? ''));
    },
  }),
}));

import { MissingWorktreeNotice } from '@/components/thread/MissingWorktreeNotice';

const thread = { id: 't1', projectId: 'p1', branch: 'funny/feat', baseBranch: 'master' };

function stateOf(partial: Partial<WorktreeState>): WorktreeState {
  return {
    state: 'restorable',
    worktreePath: '/wt/feat',
    branch: 'funny/feat',
    baseBranch: 'master',
    headCommit: null,
    recoverable: false,
    remoteOnly: false,
    ...partial,
  };
}

function renderNotice(state: WorktreeState | undefined, isOwner = true) {
  return render(
    <MissingWorktreeNotice
      thread={thread}
      state={state}
      loading={false}
      failed={false}
      isOwner={isOwner}
    />,
  );
}

const actionIds = () =>
  screen
    .queryAllByRole('button')
    .map((b) => b.getAttribute('data-testid'))
    .filter(Boolean);

beforeEach(() => {
  mocks.restore.mockClear();
  mocks.continue.mockClear();
  mocks.archive.mockClear();
});

describe('MissingWorktreeNotice', () => {
  test('restorable: names the branch, offers Restore then Archive', () => {
    renderNotice(stateOf({ state: 'restorable' }));
    expect(screen.getByTestId('missing-worktree-title').textContent).toContain('funny/feat');
    expect(actionIds()).toEqual(['missing-worktree-restore', 'missing-worktree-archive']);
  });

  test('integrated: Archive is primary, then Continue', () => {
    renderNotice(stateOf({ state: 'integrated' }));
    expect(screen.getByTestId('missing-worktree-title').textContent).toContain('master');
    expect(actionIds()).toEqual(['missing-worktree-archive', 'missing-worktree-continue']);
  });

  test('lost and recoverable: Recover commits first, with the commit', () => {
    renderNotice(stateOf({ state: 'lost', recoverable: true, headCommit: 'abcdef1234567' }));
    expect(screen.getByTestId('missing-worktree-body').textContent).toContain('abcdef12');
    expect(actionIds()).toEqual([
      'missing-worktree-recover',
      'missing-worktree-continue',
      'missing-worktree-archive',
    ]);
  });

  test('lost and not recoverable: says the work is lost, no Recover', () => {
    renderNotice(stateOf({ state: 'lost', recoverable: false }));
    expect(screen.getByTestId('missing-worktree-body').textContent).toContain('this work is lost');
    expect(actionIds()).not.toContain('missing-worktree-recover');
  });

  test('never says who removed the worktree', () => {
    for (const state of ['restorable', 'integrated', 'lost', 'unknown'] as const) {
      const { container, unmount } = renderNotice(stateOf({ state }));
      expect(container.textContent).not.toMatch(/outside funny/i);
      unmount();
    }
  });

  test('a viewer who is not the owner gets no action', () => {
    renderNotice(undefined, false);
    expect(actionIds()).toEqual([]);
    expect(screen.getByTestId('missing-worktree-notice').textContent).toContain('owner');
  });

  test('Restore runs the action and shows a refusal', async () => {
    mocks.restore.mockResolvedValueOnce({ message: 'cannot be restored now' });
    renderNotice(stateOf({ state: 'restorable' }));
    fireEvent.click(screen.getByTestId('missing-worktree-restore'));
    await waitFor(() =>
      expect(screen.getByTestId('missing-worktree-error').textContent).toContain(
        'cannot be restored now',
      ),
    );
    expect(mocks.restore).toHaveBeenCalledWith('t1');
  });

  test('Archive asks first, warning that the branch goes too', async () => {
    renderNotice(stateOf({ state: 'restorable' }));
    fireEvent.click(screen.getByTestId('missing-worktree-archive'));
    expect(await screen.findByText(/also deletes the branch funny\/feat/)).toBeTruthy();
    expect(mocks.archive).not.toHaveBeenCalled();
  });
});
