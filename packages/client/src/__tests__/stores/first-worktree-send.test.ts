/**
 * The first send of a backlog worktree thread, whose worktree is made then. The
 * send marked the thread `running`, which refuses the runner's `setting_up`: for
 * the whole setup the thread read as one whose worktree is gone, and the
 * conversation showed "This thread's worktree no longer exists".
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { Thread } from '@funny/shared';

import { buildThread, withThreadIndex } from '@/data/threads/testing';
import { isWorktreeMissing } from '@/lib/thread-variant';
import { useThreadStore } from '@/stores/thread-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

function loadThread(overrides: Partial<Thread> = {}) {
  const thread = buildThread({
    id: 't1',
    projectId: 'p1',
    mode: 'worktree',
    branch: 'app/feature',
    worktreePath: undefined,
    status: 'idle',
    initialPrompt: 'build it',
    ...overrides,
  });
  useThreadStore.setState({
    ...withThreadIndex({ threadsById: { t1: thread } }),
    threadDataById: { t1: { ...thread, messages: [], threadEvents: [] } },
  });
}

const store = () => useThreadStore.getState();
const loaded = () => store().threadDataById.t1!;

beforeEach(() => void installTestDataLayer());
afterEach(() => resetTestDataLayer());

describe('first send of a backlog worktree thread', () => {
  test('shows the setup at once, then the agent, never a missing worktree', () => {
    loadThread();
    store().appendOptimisticMessage('t1', 'build it');
    expect(loaded().status).toBe('setting_up');
    expect(isWorktreeMissing(loaded(), undefined)).toBe(false);

    store().handleWSStatus('t1', { status: 'setting_up' });
    expect(loaded().status).toBe('setting_up');

    store().handleWSWorktreeSetupComplete('t1', { branch: 'app/feature', worktreePath: '/wt/f' });
    store().handleWSStatus('t1', { status: 'running' });
    expect(loaded().status).toBe('running');
    expect(loaded().worktreePath).toBe('/wt/f');
  });

  test('a refused send gives the thread back its draft', () => {
    loadThread();
    store().appendOptimisticMessage('t1', 'build it');
    store().revertOptimisticRun('t1');
    expect(loaded().status).toBe('idle');
    expect(loaded().initialPrompt).toBe('build it');
  });

  test.each([
    ['a local thread', { mode: 'local' }],
    ['a thread whose worktree is held for it', { worktreePath: '/wt/f' }],
    ['a sandbox thread', { runtime: 'sandbox' }],
    ['a thread that ran', { status: 'completed', worktreePath: '/wt/f' }],
  ] as const)('%s still shows as running', (_name, overrides) => {
    loadThread(overrides);
    store().appendOptimisticMessage('t1', 'build it');
    expect(loaded().status).toBe('running');
  });
});
