import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { okAsync } from 'neverthrow';

const recordThreadHead = vi.fn(() => okAsync('abc123'));
mock.module('@funny/core/git', () => ({ recordThreadHead }));

import {
  recordThreadHeadOnCompletedHandler,
  recordThreadHeadOnTurnEndedHandler,
} from '../../services/handlers/thread-head-handler.js';
import { createHandlerContext } from '../helpers/builders-handlers.js';

const ctx = createHandlerContext();
const event = {
  threadId: 't1',
  projectId: 'p1',
  userId: 'u1',
  worktreePath: '/wt/feat',
  cwd: '/wt/feat',
};

beforeEach(() => recordThreadHead.mockClear());

describe('thread head handlers', () => {
  test('a worktree thread records its head when a run or a held turn ends', async () => {
    await recordThreadHeadOnCompletedHandler.action(
      { ...event, status: 'completed', cost: 0 },
      ctx,
    );
    await recordThreadHeadOnTurnEndedHandler.action(event, ctx);
    expect(recordThreadHead).toHaveBeenCalledTimes(2);
    expect(recordThreadHead).toHaveBeenCalledWith('/wt/feat', 't1');
  });

  test('a thread without a worktree is skipped', async () => {
    const local = { ...event, worktreePath: null, cwd: '/repo' };
    expect(await recordThreadHeadOnTurnEndedHandler.filter!(local, ctx)).toBe(false);
  });
});
