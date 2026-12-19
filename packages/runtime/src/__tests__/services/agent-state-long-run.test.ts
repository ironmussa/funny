import { afterEach, describe, expect, test, vi } from 'bun:test';

import { AgentMessageHandler } from '../../services/agent-message-handler.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import {
  buildThreadRecord,
  createThreadManagerFake,
  createWsBrokerFake,
} from '../helpers/builders.js';

const THREAD_ID = 'thread-long-run';

describe('AgentStateTracker — long-running agents', () => {
  afterEach(() => vi.useRealTimers());

  test('the stale sweep keeps the dedup state of an agent that is still sending messages', async () => {
    vi.useFakeTimers();
    const state = new AgentStateTracker();
    state.clearRunState(THREAD_ID); // run starts
    state.threadUserIds.set(THREAD_ID, 'user-1');
    state.cliToDbMsgId.set(THREAD_ID, new Map([['cli-1', 'db-1']]));

    let n = 0;
    const handler = new AgentMessageHandler(
      state,
      createThreadManagerFake({
        getThread: vi.fn(async () => buildThreadRecord({ userId: 'user-1', status: 'running' })),
        updateThread: vi.fn(async () => undefined),
        insertMessage: vi.fn(async () => `db-${++n + 1}`),
        updateMessage: vi.fn(async () => undefined),
      }),
      createWsBrokerFake(),
      () => undefined,
    );

    // Two hours of steady activity, longer than the 1h stale threshold.
    for (let minute = 0; minute < 120; minute += 10) {
      vi.advanceTimersByTime(10 * 60 * 1000);
      await handler.handle(THREAD_ID, {
        type: 'assistant',
        hasStableMessageId: true,
        message: { id: `cli-${minute}`, content: [{ type: 'text', text: 'working' }] },
      });
      state.sweepStale();
    }

    expect(state.cliToDbMsgId.get(THREAD_ID)?.get('cli-1')).toBe('db-1');
    expect(state.threadUserIds.get(THREAD_ID)).toBe('user-1');
  });

  test('a thread with no activity for over an hour is still swept', () => {
    vi.useFakeTimers();
    const state = new AgentStateTracker();
    state.clearRunState(THREAD_ID);
    state.cliToDbMsgId.set(THREAD_ID, new Map([['cli-1', 'db-1']]));
    vi.advanceTimersByTime(AgentStateTracker.STALE_THREAD_AGE_MS + 1);
    expect(state.sweepStale()).toBe(1);
    expect(state.cliToDbMsgId.has(THREAD_ID)).toBe(false);
  });

  // An approval left waiting for over an hour continues the same process when
  // answered, without a new start: the sweep must not drop its secret redactor
  // (the agent would then print secrets unredacted) or its pending permission.
  test('the stale sweep keeps the state of a silent thread whose agent is still running', () => {
    vi.useFakeTimers();
    const state = new AgentStateTracker((id) => id === THREAD_ID);
    state.clearRunState(THREAD_ID);
    const redact = (text: string) => text.replaceAll('hunter22', '[secret:PW]');
    state.secretRedactors.set(THREAD_ID, redact);
    state.structuredPermissionRequests.set(THREAD_ID, new Map() as never);
    state.clearRunState('thread-ended');

    vi.advanceTimersByTime(AgentStateTracker.STALE_THREAD_AGE_MS + 1);

    expect(state.sweepStale()).toBe(1);
    expect(state.secretRedactors.get(THREAD_ID)).toBe(redact);
    expect(state.structuredPermissionRequests.has(THREAD_ID)).toBe(true);
  });

  test('the capacity cap evicts threads whose agent ended, never a live one', () => {
    const live = 'thread-live';
    const state = new AgentStateTracker((id) => id === live);
    state.clearRunState(live);
    state.secretRedactors.set(live, (text) => text);
    for (let i = 0; i < AgentStateTracker.MAX_TRACKED_THREADS; i++) state.touch(`thread-${i}`);

    expect(state.secretRedactors.has(live)).toBe(true);
  });
});
