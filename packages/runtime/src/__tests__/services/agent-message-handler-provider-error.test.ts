import { describe, test, expect, vi } from 'bun:test';

import type { CLIMessage } from '@funny/core/agents';

import { AgentMessageHandler } from '../../services/agent-message-handler.js';
import { resultErrorFields } from '../../services/agent-message-handler/helpers.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { buildThreadRecord, createThreadManagerFake } from '../helpers/builders.js';

const THREAD_ID = 'thread-provider-error';

function makeHandler() {
  const state = new AgentStateTracker();
  state.threadUserIds.set(THREAD_ID, 'user-1');

  const emitted: Array<{ type: string; data: any }> = [];
  const wsBroker = {
    emit: vi.fn(),
    emitToUser: vi.fn((_userId: string, event: any) => {
      emitted.push({ type: event.type, data: event.data });
    }),
  };

  const updates: Array<Record<string, unknown>> = [];
  let toolCallSeq = 0;
  const threadManager = createThreadManagerFake({
    getThread: vi.fn(async () =>
      buildThreadRecord({
        id: THREAD_ID,
        userId: 'user-1',
        projectId: 'proj-1',
        status: 'running',
        stage: 'review',
      }),
    ),
    insertMessage: vi.fn(async () => 'db-msg-1'),
    updateMessage: vi.fn(async () => undefined),
    findToolCall: vi.fn(async () => undefined),
    insertToolCall: vi.fn(async () => `tc-${++toolCallSeq}`),
    getToolCall: vi.fn(async () => undefined),
    updateToolCallOutput: vi.fn(async () => undefined),
    updateThread: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
      updates.push(patch);
    }),
  });

  const handler = new AgentMessageHandler(state, threadManager, wsBroker, () => undefined);
  return { handler, state, emitted, updates, threadManager };
}

const LIMIT_TEXT = "You've hit your session limit · resets 2:40pm (America/Bogota)";

function providerErrorAssistant(
  error = 'API Error: Server is temporarily limiting requests · Rate limited',
): CLIMessage {
  return {
    type: 'assistant',
    message: {
      id: 'cli-err',
      content: [{ type: 'tool_use', id: 'tu-err-1', name: 'ProviderError', input: { error } }],
    },
  };
}

/** The provider's rate-limit notice (`resetsAt` in epoch seconds). */
function rateLimitNotice(status: 'allowed' | 'rejected'): CLIMessage {
  return {
    type: 'rate_limit',
    sessionId: 'sess-1',
    info: { status, resetsAt: 1_797_000_000, rateLimitType: 'five_hour' },
  };
}

function textAssistant(text: string): CLIMessage {
  return {
    type: 'assistant',
    message: { id: 'cli-text', content: [{ type: 'text', text }] },
  };
}

function successResult(): CLIMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 10,
    num_turns: 1,
    result: 'done',
    total_cost_usd: 0.01,
    session_id: 'sess-1',
  };
}

describe('AgentMessageHandler — provider error → failed', () => {
  test('a ProviderError followed by a success result fails the thread', async () => {
    const { handler, state, emitted, updates } = makeHandler();

    await handler.handle(THREAD_ID, providerErrorAssistant());
    expect(state.providerErrorPending.has(THREAD_ID)).toBe(true);

    await handler.handle(THREAD_ID, successResult());

    // The process has exited: the thread must end `failed` — neither
    // `completed` nor `waiting` (nothing is waiting for input).
    const statusUpdate = updates.find((u) => 'status' in u);
    expect(statusUpdate?.status).toBe('failed');
    expect(statusUpdate && 'completedAt' in statusUpdate).toBe(true);

    const result = emitted.find((e) => e.type === 'agent:result');
    expect(result?.data.status).toBe('failed');
    expect(result?.data.waitingReason).toBeUndefined();
    expect(result?.data.errorReason).toBe('provider_error');
    expect(result?.data.error).toBe(
      'API Error: Server is temporarily limiting requests · Rate limited',
    );

    // Flag is cleared after the result so the next run starts clean.
    expect(state.providerErrorPending.has(THREAD_ID)).toBe(false);
  });

  test('a ProviderError that the agent recovers from completes normally', async () => {
    const { handler, state, emitted, updates } = makeHandler();

    await handler.handle(THREAD_ID, providerErrorAssistant());
    expect(state.providerErrorPending.has(THREAD_ID)).toBe(true);

    // Real progress after the error clears the pending flag.
    await handler.handle(THREAD_ID, textAssistant('Recovered, continuing the work.'));
    expect(state.providerErrorPending.has(THREAD_ID)).toBe(false);

    await handler.handle(THREAD_ID, successResult());

    const statusUpdate = updates.find((u) => 'status' in u);
    expect(statusUpdate?.status).toBe('completed');

    const result = emitted.find((e) => e.type === 'agent:result');
    expect(result?.data.status).toBe('completed');
    expect(result?.data.waitingReason).toBeUndefined();
  });
});

describe('resultErrorFields — account limit (factory-account-limit-pause)', () => {
  const result = successResult() as Extract<CLIMessage, { type: 'result' }>;

  test('a provider error after a rejected notice is account_limit with its reset', () => {
    const fields = resultErrorFields(result, LIMIT_TEXT, {
      resetsAt: '2026-12-15T19:40:00.000Z',
      window: 'five_hour',
    });
    expect(fields).toEqual({
      errorReason: 'account_limit',
      error: LIMIT_TEXT,
      accountLimit: { resetsAt: '2026-12-15T19:40:00.000Z', window: 'five_hour' },
    });
  });

  test('the limit message alone is account_limit without a reset time', () => {
    const fields = resultErrorFields(result, LIMIT_TEXT);
    expect(fields.errorReason).toBe('account_limit');
    expect(fields.accountLimit).toEqual({});
  });

  test('any other provider error stays provider_error', () => {
    const fields = resultErrorFields(result, 'API Error: 529 Overloaded');
    expect(fields).toEqual({ errorReason: 'provider_error', error: 'API Error: 529 Overloaded' });
  });
});

describe('AgentMessageHandler — account limit (factory-account-limit-pause)', () => {
  test('a rejected notice is recorded for the run, an allowed one is not', async () => {
    const { handler, state } = makeHandler();

    await handler.handle(THREAD_ID, rateLimitNotice('allowed'));
    expect(state.rateLimitRejected.has(THREAD_ID)).toBe(false);

    await handler.handle(THREAD_ID, rateLimitNotice('rejected'));
    expect(state.rateLimitRejected.get(THREAD_ID)).toEqual({
      resetsAt: new Date(1_797_000_000 * 1000).toISOString(),
      window: 'five_hour',
    });

    state.clearRunState(THREAD_ID);
    expect(state.rateLimitRejected.has(THREAD_ID)).toBe(false);
  });

  test('a turn cut by the limit fails with account_limit and the reset time', async () => {
    const { handler, state, emitted, updates } = makeHandler();

    await handler.handle(THREAD_ID, rateLimitNotice('rejected'));
    await handler.handle(THREAD_ID, providerErrorAssistant(LIMIT_TEXT));
    await handler.handle(THREAD_ID, successResult());

    expect(updates.find((u) => 'status' in u)?.status).toBe('failed');
    const result = emitted.find((e) => e.type === 'agent:result');
    expect(result?.data.status).toBe('failed');
    expect(result?.data.errorReason).toBe('account_limit');
    expect(result?.data.error).toBe(LIMIT_TEXT);
    expect(result?.data.accountLimit).toEqual({
      resetsAt: new Date(1_797_000_000 * 1000).toISOString(),
      window: 'five_hour',
    });
    // The notice belongs to this run only.
    expect(state.rateLimitRejected.has(THREAD_ID)).toBe(false);
  });

  test('a rejected notice the turn recovers from does not fail it', async () => {
    const { handler, emitted } = makeHandler();

    await handler.handle(THREAD_ID, rateLimitNotice('rejected'));
    await handler.handle(THREAD_ID, textAssistant('Still going.'));
    await handler.handle(THREAD_ID, successResult());

    const result = emitted.find((e) => e.type === 'agent:result');
    expect(result?.data.status).toBe('completed');
    expect(result?.data.errorReason).toBeUndefined();
  });
});
