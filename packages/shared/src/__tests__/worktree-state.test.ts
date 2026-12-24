import { describe, expect, test } from 'bun:test';

import {
  allowsWorktreeAction,
  decideWorktreeState,
  isWorktreeRemoved,
  shouldSettleIntegrated,
  worktreeActions,
  worktreeMissingMessage,
  type WorktreeStateFacts,
} from '../worktree-state.js';

const gone: WorktreeStateFacts = {
  checkoutExists: false,
  localBranchExists: false,
  remoteBranchExists: false,
  headCommit: null,
  commitExists: false,
  inBase: false,
};

describe('decideWorktreeState', () => {
  test.each([
    ['checkout exists', { checkoutExists: true }, 'present', false, false],
    ['branch kept locally', { localBranchExists: true }, 'restorable', false, false],
    ['branch only on origin', { remoteBranchExists: true }, 'restorable', false, true],
    ['nothing recorded', {}, 'unknown', false, false],
    [
      'head in base',
      { headCommit: 'abc', commitExists: true, inBase: true },
      'integrated',
      false,
      false,
    ],
    ['head not in base', { headCommit: 'abc', commitExists: true }, 'lost', true, false],
    ['head no longer in the repository', { headCommit: 'abc' }, 'lost', false, false],
  ] as const)('%s → %s', (_name, facts, state, recoverable, remoteOnly) => {
    expect(decideWorktreeState({ ...gone, ...facts })).toEqual({ state, recoverable, remoteOnly });
  });
});

describe('worktreeActions', () => {
  test('each state offers its actions, the primary first', () => {
    expect(worktreeActions({ state: 'present', recoverable: false })).toEqual([]);
    expect(worktreeActions({ state: 'restorable', recoverable: false })).toEqual([
      'restore',
      'archive',
    ]);
    expect(worktreeActions({ state: 'integrated', recoverable: false })).toEqual([
      'archive',
      'continue',
    ]);
    expect(worktreeActions({ state: 'lost', recoverable: true })).toEqual([
      'recover',
      'continue',
      'archive',
    ]);
    expect(worktreeActions({ state: 'lost', recoverable: false })).toEqual(['continue', 'archive']);
    expect(worktreeActions({ state: 'unknown', recoverable: false })).toEqual([
      'continue',
      'archive',
    ]);
  });

  test('restore is refused once the branch is gone', () => {
    expect(allowsWorktreeAction({ state: 'integrated', recoverable: false }, 'restore')).toBe(
      false,
    );
  });
});

describe('isWorktreeRemoved', () => {
  const cleared = { mode: 'worktree', worktreePath: null, runtime: 'local', status: 'completed' };

  test.each(['completed', 'failed', 'stopped', 'interrupted'])(
    'a %s worktree thread without a path: funny removed it',
    (status) => expect(isWorktreeRemoved({ ...cleared, status })).toBe(true),
  );

  test.each(['idle', 'setting_up', 'pending', undefined])(
    'status %s: the worktree is still to come, or unknown',
    (status) => expect(isWorktreeRemoved({ ...cleared, status })).toBe(false),
  );

  test.each([
    ['one with a path', { worktreePath: '/wt/feat' }],
    ['a sandbox thread', { runtime: 'sandbox' }],
    ['a local thread', { mode: 'local' }],
  ])('never %s', (_name, fields) => {
    expect(isWorktreeRemoved({ ...cleared, ...fields })).toBe(false);
  });
});

test('the missing-worktree message does not say who removed it', () => {
  const message = worktreeMissingMessage('/w/feat');
  expect(message).toContain('/w/feat');
  expect(message).not.toMatch(/outside funny|branch/i);
});

describe('shouldSettleIntegrated', () => {
  test.each([
    ['in review, never done', { stage: 'review' }, false, true],
    ['already done', { stage: 'done' }, false, false],
    ['moved out of done by the user', { stage: 'review' }, true, false],
    ['archived', { stage: 'review', archived: true }, false, false],
  ] as const)('%s', (_name, thread, enteredDone, expected) => {
    expect(shouldSettleIntegrated(thread, enteredDone)).toBe(expected);
  });
});
