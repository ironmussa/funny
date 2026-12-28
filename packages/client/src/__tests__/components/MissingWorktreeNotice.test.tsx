/**
 * The notice in place of the composer of a thread whose worktree checkout is
 * gone (openspec missing-worktree-state): each state says what happened and
 * offers its actions, the primary first; lost work that cannot be recovered
 * says so; a viewer who is not the owner gets no action. Done and Archive close
 * the thread's grid column and say so in a toast, only once the write succeeded.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { WorktreeState } from '@funny/shared/worktree-state';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { err, ok, type Result } from 'neverthrow';

import en from '@/locales/en/translation.json';

const mocks = (() => ({
  restore: vi.fn(async () => null as null | { message: string; friendlyMessage?: string }),
  continue: vi.fn(async () => null),
  archive: vi.fn(async () => ok(undefined) as Result<void, Error>),
  moveStage: vi.fn(async () => ok(undefined) as Result<void, Error>),
  removeFromGrid: vi.fn(),
  cleanupActor: vi.fn(),
  toastSuccess: vi.fn(),
  continueInNewThread: vi.fn(),
}))();

mock.module('@/data/worktree-state/actions', () => ({
  restoreWorktree: mocks.restore,
  continueInNewWorktree: mocks.continue,
}));
mock.module('@/data/threads/actions', () => ({
  archiveThread: mocks.archive,
  moveThreadStage: mocks.moveStage,
}));
mock.module('@/components/live-columns/grid-thread-opener', () => ({
  removeThreadFromGrid: mocks.removeFromGrid,
}));
mock.module('@/hooks/use-continue-in-new-thread', () => ({
  useContinueInNewThread: () => mocks.continueInNewThread,
}));
mock.module('@/stores/thread-machine-bridge', () => ({
  cleanupThreadActor: mocks.cleanupActor,
}));
mock.module('@/components/ui/toast', () => ({
  toast: { success: mocks.toastSuccess, error: vi.fn(), info: vi.fn(), warning: vi.fn() },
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

const thread = {
  id: 't1',
  projectId: 'p1',
  title: 'Slow operations',
  branch: 'funny/feat',
  baseBranch: 'master',
  stage: 'in_progress' as const,
};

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

function renderNotice(
  state: WorktreeState | undefined,
  isOwner = true,
  noticeThread: Omit<typeof thread, 'stage'> & {
    stage: 'in_progress' | 'done';
    readOnly?: boolean;
  } = thread,
) {
  return render(
    <MissingWorktreeNotice
      thread={noticeThread}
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
  for (const fn of Object.values(mocks)) fn.mockClear();
});

describe('MissingWorktreeNotice', () => {
  test('read-only: a new thread first, and the worktree only to ask again', () => {
    renderNotice(stateOf({ state: 'integrated' }), true, { ...thread, readOnly: true });
    expect(screen.getByTestId('missing-worktree-body').textContent).toBe(
      en.missingWorktree.readOnly.body,
    );
    expect(actionIds()).toEqual([
      'missing-worktree-new-thread',
      'missing-worktree-continue',
      'missing-worktree-done',
      'missing-worktree-archive',
    ]);
    expect(screen.getByTestId('missing-worktree-new-thread').className).not.toContain('border');
    expect(screen.getByTestId('missing-worktree-continue').textContent).toBe(
      en.missingWorktree.readOnly.reopen,
    );

    fireEvent.click(screen.getByTestId('missing-worktree-new-thread'));
    expect(mocks.continueInNewThread).toHaveBeenCalledTimes(1);
    expect(mocks.continue).not.toHaveBeenCalled();
  });

  test('restorable: names the branch, offers Restore, Done then Archive', () => {
    renderNotice(stateOf({ state: 'restorable' }));
    expect(screen.getByTestId('missing-worktree-title').textContent).toContain('funny/feat');
    expect(actionIds()).toEqual([
      'missing-worktree-restore',
      'missing-worktree-done',
      'missing-worktree-archive',
    ]);
  });

  test('integrated: Done left of Archive, Archive stays primary, then Continue', () => {
    renderNotice(stateOf({ state: 'integrated' }));
    expect(screen.getByTestId('missing-worktree-title').textContent).toContain('master');
    expect(actionIds()).toEqual([
      'missing-worktree-done',
      'missing-worktree-archive',
      'missing-worktree-continue',
    ]);
    expect(screen.getByTestId('missing-worktree-archive').className).not.toContain('border');
    expect(screen.getByTestId('missing-worktree-done').className).toContain('border');
  });

  test('Done moves the thread to done, closes its grid column and says so', async () => {
    renderNotice(stateOf({ state: 'unknown' }));
    fireEvent.click(screen.getByTestId('missing-worktree-done'));
    await waitFor(() => expect(mocks.removeFromGrid).toHaveBeenCalledWith('t1'));
    expect(mocks.moveStage).toHaveBeenCalledWith('t1', 'done');
    expect(mocks.toastSuccess).toHaveBeenCalledWith(en.missingWorktree.toast.done);
    expect(mocks.archive).not.toHaveBeenCalled();
  });

  test('a Done the server refuses keeps the column open and says nothing more', async () => {
    mocks.moveStage.mockResolvedValueOnce(err(new Error('refused')));
    renderNotice(stateOf({ state: 'unknown' }));
    fireEvent.click(screen.getByTestId('missing-worktree-done'));
    await waitFor(() => expect(mocks.moveStage).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('missing-worktree-done')).not.toBeDisabled());
    expect(mocks.removeFromGrid).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  test('a thread already in done gets no Done', () => {
    renderNotice(stateOf({ state: 'unknown' }), true, { ...thread, stage: 'done' });
    expect(actionIds()).toEqual(['missing-worktree-continue', 'missing-worktree-archive']);
  });

  test('lost and recoverable: Recover commits first, with the commit', () => {
    renderNotice(stateOf({ state: 'lost', recoverable: true, headCommit: 'abcdef1234567' }));
    expect(screen.getByTestId('missing-worktree-body').textContent).toContain('abcdef12');
    expect(actionIds()).toEqual([
      'missing-worktree-recover',
      'missing-worktree-continue',
      'missing-worktree-done',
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

  test('a confirmed Archive closes the grid column and says so', async () => {
    renderNotice(stateOf({ state: 'integrated' }));
    fireEvent.click(screen.getByTestId('missing-worktree-archive'));
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(mocks.removeFromGrid).toHaveBeenCalledWith('t1'));
    expect(mocks.archive).toHaveBeenCalledWith('t1');
    expect(mocks.toastSuccess).toHaveBeenCalledWith(en.missingWorktree.toast.archived);
  });
});
