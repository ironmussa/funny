import { describe, expect, test, vi } from 'bun:test';

import type { CLIMessage } from '@funny/core/agents';

import { AgentMessageHandler } from '../../services/agent-message-handler.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { ToolCallTimer } from '../../services/tool-call-timing.js';
import { buildThreadRecord, createThreadManagerFake } from '../helpers/builders.js';

function timer() {
  let clock = 1_000;
  const record = vi.fn();
  const t = new ToolCallTimer(() => clock, record);
  return { t, record, advance: (ms: number) => (clock += ms) };
}

describe('ToolCallTimer', () => {
  test('times a call from its first sight to its result', () => {
    const { t, record, advance } = timer();
    t.started('th', 'tu1', 'Bash');
    advance(250);
    t.started('th', 'tu1', 'Bash'); // a streamed re-send does not restart the clock
    advance(50);
    t.ended('th', 'tu1', false);
    expect(record).toHaveBeenCalledWith('agent.tool_call.duration', 300, {
      unit: 'ms',
      attributes: { tool: 'Bash', outcome: 'ok' },
    });
  });

  test('an error result is recorded once, with outcome error', () => {
    const { t, record, advance } = timer();
    t.started('th', 'tu1', 'Read');
    advance(10);
    t.ended('th', 'tu1', true);
    t.ended('th', 'tu1', true);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![2]).toEqual({
      unit: 'ms',
      attributes: { tool: 'Read', outcome: 'error' },
    });
  });

  test('results of unknown or forgotten calls are not recorded', () => {
    const { t, record } = timer();
    t.ended('th', 'never-started', false);
    t.started('th', 'tu1', 'Edit');
    t.forget('th');
    t.ended('th', 'tu1', false);
    expect(record).not.toHaveBeenCalled();
  });
});

describe('AgentMessageHandler tool call timing', () => {
  const THREAD_ID = 'thread-timing';

  test('a tool_use starts and its tool_result ends the timer', async () => {
    const state = new AgentStateTracker();
    state.threadUserIds.set(THREAD_ID, 'user-1');
    const started = vi.spyOn(state.toolCallTimer, 'started');
    const ended = vi.spyOn(state.toolCallTimer, 'ended');
    let ids = 0;
    const tm = {
      ...createThreadManagerFake(),
      getThread: vi.fn(async () =>
        buildThreadRecord({ id: THREAD_ID, userId: 'user-1', projectId: 'p1', status: 'running' }),
      ),
      updateThread: vi.fn(async () => undefined),
      insertMessage: vi.fn(async () => `msg-${++ids}`),
      updateMessage: vi.fn(async () => undefined),
      findToolCall: vi.fn(async () => undefined),
      insertToolCall: vi.fn(async () => `tc-${++ids}`),
      getToolCall: vi.fn(async () => undefined),
      updateToolCallOutput: vi.fn(async () => undefined),
    };
    const handler = new AgentMessageHandler(
      state,
      tm,
      { emit: vi.fn(), emitToUser: vi.fn() },
      () => undefined,
    );
    const use: CLIMessage = {
      type: 'assistant',
      hasStableMessageId: true,
      message: {
        id: 'cli-1',
        content: [{ type: 'tool_use', id: 'tu-1', name: 'Grep', input: { pattern: 'x' } }],
      },
    };
    const result: CLIMessage = {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'oops', is_error: true }],
      },
    };
    await handler.handle(THREAD_ID, use);
    await handler.handle(THREAD_ID, result);
    expect(started).toHaveBeenCalledWith(THREAD_ID, 'tu-1', 'Grep');
    expect(ended).toHaveBeenCalledWith(THREAD_ID, 'tu-1', true);
  });
});
