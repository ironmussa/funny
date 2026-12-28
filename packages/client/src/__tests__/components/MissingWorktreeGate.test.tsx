/**
 * The gate that puts the missing-worktree notice in the composer's place, from
 * the thread's row: a worktree funny removed left a composer whose messages
 * were all refused (`Worktree thread … has no worktreePath`).
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import { mocked } from '@funny/test-kit';
import { screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const actualApi = { ...(await import('@/lib/api')) };
const getWorktreeState = vi.fn();
mock.module('@/lib/api', () => ({ ...actualApi, api: { ...actualApi.api, getWorktreeState } }));

import { MissingWorktreeGate } from '@/components/thread/MissingWorktreeNotice';
import { buildThread, withThreadIndex } from '@/data/threads/testing';
import { useThreadStore } from '@/stores/thread-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

function renderGate(overrides: Partial<Thread>) {
  const thread = buildThread({
    id: 't1',
    projectId: 'p1',
    userId: 'me',
    mode: 'worktree',
    worktreePath: undefined,
    ...overrides,
  });
  useThreadStore.setState(withThreadIndex({ threadsById: { t1: thread } }));
  renderWithProviders(
    <MissingWorktreeGate threadId="t1" ownerId="me" selfUserId="me">
      <div data-testid="composer" />
    </MissingWorktreeGate>,
  );
}

beforeEach(() => {
  installTestDataLayer();
  mocked(getWorktreeState).mockReturnValue(
    okAsync({
      state: 'unknown',
      worktreePath: null,
      branch: null,
      baseBranch: 'master',
      headCommit: null,
      recoverable: false,
      remoteOnly: false,
    }),
  );
});

afterEach(() => {
  resetTestDataLayer();
  getWorktreeState.mockReset();
});

describe('MissingWorktreeGate', () => {
  test.each(['review', 'done'] as const)(
    'a %s thread whose worktree funny removed offers to continue, not a composer',
    async (stage) => {
      renderGate({ status: 'completed', stage });
      expect(await screen.findByTestId('missing-worktree-continue')).toBeTruthy();
      expect(screen.queryByTestId('composer')).toBeNull();
    },
  );

  test.each([
    ['being set up', { status: 'setting_up' }],
    ['of the backlog', { status: 'idle' }],
    ['in a sandbox', { status: 'completed', runtime: 'sandbox' }],
  ] as const)('a thread %s keeps its composer', (_name, fields) => {
    renderGate(fields);
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(getWorktreeState).not.toHaveBeenCalled();
  });
});
