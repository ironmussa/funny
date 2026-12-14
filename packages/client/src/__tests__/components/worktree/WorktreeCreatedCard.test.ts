import { describe, expect, test } from 'bun:test';

import type { ThreadEvent, WorktreeCreatedEventData } from '@funny/shared';
import { parseWorktreeCreatedEventData } from '@funny/shared/contracts/worktree-created';

import type { GitProgressStep } from '@/components/GitProgressModal';
import {
  LIVE_WORKTREE_EVENT_ID,
  readWorktreeCreated,
  withLiveWorktreeCard,
  worktreeCreatedStates,
} from '@/components/worktree/WorktreeCreatedCard';
import { buildGroupedRenderItems } from '@/lib/render-items';

const stored: WorktreeCreatedEventData = {
  ok: true,
  branch: 'funny/fix-it',
  worktreePath: '/wt/fix-it',
  steps: [{ label: 'Creating worktree', status: 'completed' }],
};

const storedEvent: ThreadEvent = {
  id: 'e1',
  threadId: 't1',
  type: 'worktree:created',
  data: JSON.stringify(stored),
  createdAt: '2026-12-14T10:00:05.000Z',
};

const step = (status: GitProgressStep['status']): GitProgressStep => ({
  id: 'create',
  label: 'Creating worktree',
  status,
});

describe('withLiveWorktreeCard', () => {
  test('adds the live card while the thread prepares its worktree', () => {
    const events = withLiveWorktreeCard([], 't1', 'setting_up');
    expect(events?.map((e) => e.id)).toEqual([LIVE_WORKTREE_EVENT_ID]);
  });

  test('adds nothing once the stored card exists, or after the setup', () => {
    const events = [storedEvent];
    expect(withLiveWorktreeCard(events, 't1', 'setting_up')).toBe(events);
    expect(withLiveWorktreeCard(undefined, 't1', 'running')).toBeUndefined();
  });
});

describe('readWorktreeCreated', () => {
  test('reads the stored payload; the live card has none', () => {
    expect(readWorktreeCreated(storedEvent)).toEqual(stored);
    // A loaded thread's events carry their data already decoded.
    expect(parseWorktreeCreatedEventData(JSON.parse(storedEvent.data))).toEqual(stored);
    const [live] = withLiveWorktreeCard([], 't1', 'setting_up')!;
    expect(readWorktreeCreated(live)).toBeNull();
  });
});

describe('worktreeCreatedStates', () => {
  test('from the stored event', () => {
    expect(worktreeCreatedStates(stored, [])).toEqual({ create: 'completed', run: 'completed' });
    expect(worktreeCreatedStates({ ...stored, ok: false, error: 'boom' }, [])).toEqual({
      create: 'failed',
      run: 'pending',
    });
  });

  test('from the live steps', () => {
    expect(worktreeCreatedStates(null, [step('running')])).toEqual({
      create: 'running',
      run: 'pending',
    });
    expect(worktreeCreatedStates(null, [step('failed')])).toEqual({
      create: 'failed',
      run: 'pending',
    });
  });
});

describe('the worktree card in the conversation', () => {
  const userMessage = {
    id: 'm1',
    role: 'user',
    content: 'Fix it',
    timestamp: '2026-12-14T10:00:00.000Z',
    toolCalls: [],
  };
  const reply = {
    id: 'm2',
    role: 'assistant',
    content: 'Done',
    timestamp: '2026-12-14T10:00:10.000Z',
    toolCalls: [],
  };

  test('the stored card sits between the first message and the reply', () => {
    const items = buildGroupedRenderItems([userMessage, reply], [storedEvent]);
    expect(items.map((item) => item.type)).toEqual(['message', 'thread-event', 'message']);
  });

  test('the live card follows the message while the worktree is prepared', () => {
    const events = withLiveWorktreeCard([], 't1', 'setting_up');
    const items = buildGroupedRenderItems([userMessage], events, undefined, 'setting_up');
    expect(items.map((item) => item.type)).toEqual(['message', 'thread-event']);
  });
});
