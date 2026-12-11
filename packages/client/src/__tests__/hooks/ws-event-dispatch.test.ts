import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';

import { clearWSDispatchState } from '@/hooks/ws-event-dispatch';
import { useThreadStore } from '@/stores/thread-store';

import { buildRecordingSocket } from '../helpers/builders-stores';

// Stub RAF to be manually drained — vitest's jsdom doesn't run animation
// frames unless we drive them, which is exactly what we want for this test:
// we need to simulate the "tab hidden, RAF paused" scenario.
const rafCallbacks: Array<() => void> = [];

beforeEach(() => {
  rafCallbacks.length = 0;
  stubGlobal('requestAnimationFrame', (cb: () => void) => {
    rafCallbacks.push(cb);
    return rafCallbacks.length;
  });
  stubGlobal('cancelAnimationFrame', (id: number) => {
    rafCallbacks[id - 1] = () => {};
  });
});

afterEach(() => {
  clearWSDispatchState();
  unstubAllGlobals();
});

function drainRaf() {
  const pending = rafCallbacks.slice();
  rafCallbacks.length = 0;
  for (const cb of pending) cb();
}

describe('ws-event-dispatch — pendingMessages keying', () => {
  test('multiple distinct messages for the same thread between flushes are all applied (regression: tab-hidden message loss)', async () => {
    const calls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSMessage: (tid, data) => {
        calls.push({ threadId: tid, data });
      },
    });

    // We dispatch events by importing the module-scoped dispatchEvent.
    // It's not exported, but registerSocketIOHandlers is — we reach it via
    // a fake socket.on hook to capture the inner dispatchEvent.
    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    // Simulate: tab hidden, RAF paused. Two DIFFERENT messages arrive for the
    // same thread. Before the fix, the second overwrote the first in the Map.
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm1', role: 'assistant', content: 'first' },
    });
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm2', role: 'assistant', content: 'second' },
    });
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm3', role: 'assistant', content: 'third' },
    });

    // Now drain RAF (tab regains focus).
    drainRaf();

    // All three messages must reach handleWSMessage. Before the fix, only the
    // last (m3) survived because pendingMessages was keyed by threadId.
    expect(calls.map((c) => c.data.messageId)).toEqual(['m1', 'm2', 'm3']);
  });

  test('streaming chunks of the same message collapse to the latest content', async () => {
    const calls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSMessage: (tid, data) => {
        calls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    // Server streams the same message with growing content (same messageId).
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm1', role: 'assistant', content: 'Hel' },
    });
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm1', role: 'assistant', content: 'Hello' },
    });
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm1', role: 'assistant', content: 'Hello world' },
    });

    drainRaf();

    // Only one apply, with the latest cumulative content. The keying must
    // dedupe on messageId (not lose streaming chunks).
    expect(calls.length).toBe(1);
    expect(calls[0].data.content).toBe('Hello world');
  });

  test('unregisterSocketIOHandlers detaches all listeners (HMR dispose path)', async () => {
    const { registerSocketIOHandlers, unregisterSocketIOHandlers } =
      await import('@/hooks/ws-event-dispatch');
    const { socket, onCalls, offCalls } = buildRecordingSocket();

    registerSocketIOHandlers(socket);
    expect(onCalls.length).toBeGreaterThan(0);

    unregisterSocketIOHandlers(socket);
    expect(offCalls.length).toBe(onCalls.length);
    // Every attached handler must have been detached with the SAME reference,
    // otherwise socket.off is a no-op (Socket.IO matches by identity).
    for (let i = 0; i < onCalls.length; i++) {
      expect(offCalls[i].event).toBe(onCalls[i].event);
      expect(offCalls[i].handler).toBe(onCalls[i].handler);
    }
  });

  test('different threads do not interfere with each other', async () => {
    const calls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSMessage: (tid, data) => {
        calls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm1', role: 'assistant', content: 'A' },
    });
    handlers['agent:message']({
      threadId: 't2',
      data: { messageId: 'm2', role: 'assistant', content: 'B' },
    });

    drainRaf();

    expect(calls.length).toBe(2);
    expect(calls.map((c) => `${c.threadId}:${c.data.messageId}`).sort()).toEqual([
      't1:m1',
      't2:m2',
    ]);
  });

  test('agent:status routes to handleWSStatus after RAF flush', async () => {
    const statusCalls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSStatus: (tid, data) => {
        statusCalls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    handlers['agent:status']({ threadId: 't9', data: { status: 'running' } });
    drainRaf();

    expect(statusCalls).toEqual([{ threadId: 't9', data: { status: 'running' } }]);
  });

  test('agent:result routes to handleWSResult after RAF flush', async () => {
    const resultCalls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSResult: (tid, data) => {
        resultCalls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    handlers['agent:result']({
      threadId: 't9',
      data: { status: 'completed', cost: 0.2, duration: 5 },
    });
    drainRaf();

    expect(resultCalls).toEqual([
      { threadId: 't9', data: { status: 'completed', cost: 0.2, duration: 5 } },
    ]);
  });

  test('agent:tool_output batches and flushes via RAF', async () => {
    const toolCalls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSToolOutput: (tid, data) => {
        toolCalls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    handlers['agent:tool_output']({
      threadId: 't1',
      data: { toolCallId: 'tc1', output: 'partial' },
    });
    expect(toolCalls).toHaveLength(0);

    drainRaf();
    expect(toolCalls).toEqual([{ threadId: 't1', data: { toolCallId: 'tc1', output: 'partial' } }]);
  });

  test('agent:init applies immediately without RAF batching', async () => {
    const initCalls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSInit: (tid, data) => {
        initCalls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    handlers['agent:init']({ threadId: 't5', data: { sessionId: 'sess-1' } });

    expect(initCalls).toEqual([{ threadId: 't5', data: { sessionId: 'sess-1' } }]);
  });

  test('agent:status waiting applies immediately (not batched)', async () => {
    const statusCalls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSStatus: (tid, data) => {
        statusCalls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    handlers['agent:status']({
      threadId: 't1',
      data: { status: 'waiting', waitingReason: 'permission' },
    });

    expect(statusCalls).toHaveLength(1);
    drainRaf();
    expect(statusCalls).toHaveLength(1);
  });

  test('duplicate agent:status events are deduped per thread', async () => {
    const statusCalls: Array<{ threadId: string; data: any }> = [];
    useThreadStore.setState({
      handleWSStatus: (tid, data) => {
        statusCalls.push({ threadId: tid, data });
      },
    });

    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);

    const payload = { threadId: 't1', data: { status: 'running' } };
    handlers['agent:status'](payload);
    handlers['agent:status'](payload);
    drainRaf();

    expect(statusCalls).toHaveLength(1);
  });
});

describe('ws-event-dispatch — additional event types', () => {
  async function captureHandlers() {
    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);
    return handlers;
  }

  function recordOrder() {
    const order: string[] = [];
    useThreadStore.setState({
      handleWSMessage: (_tid, data) => {
        order.push(`message:${data.messageId}:${data.content}`);
      },
      handleWSToolCall: (_tid, data) => {
        order.push(`toolCall:${data.toolCallId}`);
      },
      handleWSToolOutput: (_tid, data) => {
        order.push(`toolOutput:${data.toolCallId}`);
      },
    });
    return order;
  }

  test('agent:tool_call applies with the frame batch, after the messages queued before it', async () => {
    const order = recordOrder();
    const handlers = await captureHandlers();
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm1', role: 'assistant', content: 'partial' },
    });
    handlers['agent:tool_call']({ threadId: 't1', data: { toolCallId: 'tc1', name: 'Read' } });

    // Deferred to the frame instead of one commit per tool call.
    expect(order).toEqual([]);
    drainRaf();
    expect(order).toEqual(['message:m1:partial', 'toolCall:tc1']);
  });

  test('a burst of tool calls applies in one flush, in arrival order', async () => {
    const order = recordOrder();
    const handlers = await captureHandlers();
    handlers['agent:message']({ threadId: 't1', data: { messageId: 'm1', content: 'a' } });
    handlers['agent:tool_call']({ threadId: 't1', data: { toolCallId: 'tc1', name: 'Read' } });
    handlers['agent:message']({ threadId: 't1', data: { messageId: 'm2', content: 'b' } });
    handlers['agent:tool_call']({ threadId: 't1', data: { toolCallId: 'tc2', name: 'Grep' } });
    handlers['agent:tool_output']({ threadId: 't1', data: { toolCallId: 'tc1', output: 'x' } });
    // A later chunk of m2 must not jump ahead of tc2.
    handlers['agent:message']({ threadId: 't1', data: { messageId: 'm2', content: 'b2' } });

    expect(rafCallbacks.length).toBe(1);
    drainRaf();
    expect(order).toEqual([
      'message:m1:a',
      'toolCall:tc1',
      'message:m2:b',
      'toolCall:tc2',
      'message:m2:b2',
      'toolOutput:tc1',
    ]);
  });

  test('interactive tool calls still apply immediately', async () => {
    const order = recordOrder();
    const handlers = await captureHandlers();
    handlers['agent:message']({ threadId: 't1', data: { messageId: 'm1', content: 'q' } });
    handlers['agent:tool_call']({
      threadId: 't1',
      data: { toolCallId: 'ask', name: 'AskUserQuestion' },
    });

    expect(order).toEqual(['message:m1:q', 'toolCall:ask']);
  });

  test('a queued running status does not land after a later waiting or error', async () => {
    const applied: string[] = [];
    useThreadStore.setState({
      handleWSStatus: (_tid, data) => {
        applied.push(data.status);
      },
      handleWSError: () => {
        applied.push('error');
      },
    });
    const handlers = await captureHandlers();

    handlers['agent:status']({ threadId: 't1', data: { status: 'running' } });
    handlers['agent:status']({
      threadId: 't1',
      data: { status: 'waiting', waitingReason: 'question' },
    });
    drainRaf();
    // The queued status applies first (with whatever stage it carried), never after.
    expect(applied).toEqual(['running', 'waiting']);

    applied.length = 0;
    handlers['agent:status']({ threadId: 't2', data: { status: 'running' } });
    handlers['agent:error']({ threadId: 't2', data: { error: 'boom' } });
    drainRaf();
    expect(applied).toEqual(['running', 'error']);
  });

  test('after an error, the next run’s running status is not dropped as a duplicate', async () => {
    const applied: string[] = [];
    useThreadStore.setState({
      handleWSStatus: (_tid, data) => {
        applied.push(data.status);
      },
      handleWSError: () => {},
    });
    const handlers = await captureHandlers();

    handlers['agent:status']({ threadId: 't3', data: { status: 'running' } });
    drainRaf();
    handlers['agent:error']({ threadId: 't3', data: { error: 'boom' } });
    handlers['agent:status']({ threadId: 't3', data: { status: 'running' } });
    drainRaf();

    expect(applied).toEqual(['running', 'running']);
  });

  test('agent:error routes to handleWSError immediately', async () => {
    const errorCalls: any[] = [];
    useThreadStore.setState({
      handleWSError: (tid, data) => {
        errorCalls.push({ tid, data });
      },
    });

    const handlers = await captureHandlers();
    handlers['agent:error']({ threadId: 't1', data: { error: 'boom' } });

    expect(errorCalls).toEqual([{ tid: 't1', data: { error: 'boom' } }]);
  });

  test('agent:compact_boundary and agent:context_usage route to store handlers', async () => {
    const compactCalls: any[] = [];
    const contextCalls: any[] = [];
    useThreadStore.setState({
      handleWSCompactBoundary: (tid, data) => {
        compactCalls.push({ tid, data });
      },
      handleWSContextUsage: (tid, data) => {
        contextCalls.push({ tid, data });
      },
    });

    const handlers = await captureHandlers();
    handlers['agent:compact_boundary']({ threadId: 't1', data: { boundary: 1 } });
    handlers['agent:context_usage']({ threadId: 't1', data: { used: 100, limit: 200 } });

    expect(compactCalls).toEqual([{ tid: 't1', data: { boundary: 1 } }]);
    expect(contextCalls).toEqual([{ tid: 't1', data: { used: 100, limit: 200 } }]);
  });

  test('thread:queue_update applies immediately without RAF batching', async () => {
    const queueCalls: any[] = [];
    useThreadStore.setState({
      handleWSQueueUpdate: (tid, data) => {
        queueCalls.push({ tid, data });
      },
    });

    const handlers = await captureHandlers();
    handlers['thread:queue_update']({ threadId: 't1', data: { queuedCount: 2 } });

    expect(queueCalls).toEqual([{ tid: 't1', data: { queuedCount: 2 } }]);
  });

  test('agent:result flushes pending batch before applying final result', async () => {
    const messageCalls: any[] = [];
    const resultCalls: any[] = [];
    useThreadStore.setState({
      handleWSMessage: (tid, data) => {
        messageCalls.push({ tid, data });
      },
      handleWSResult: (tid, data) => {
        resultCalls.push({ tid, data });
      },
    });

    const handlers = await captureHandlers();
    handlers['agent:message']({
      threadId: 't1',
      data: { messageId: 'm1', role: 'assistant', content: 'almost done' },
    });
    handlers['agent:result']({
      threadId: 't1',
      data: { status: 'completed', cost: 0.1, duration: 3 },
    });

    expect(messageCalls).toHaveLength(1);
    expect(resultCalls).toEqual([
      { tid: 't1', data: { status: 'completed', cost: 0.1, duration: 3 } },
    ]);
  });
});

describe('ws-event-dispatch: which threads have a turn open', () => {
  test('a turn is open from the agent start to its result, a held one included', async () => {
    const { readTurnOpen } = await import('@/stores/open-turn-store');
    useThreadStore.setState({ handleWSStatus: () => {}, handleWSResult: () => {} });
    const { registerSocketIOHandlers } = await import('@/hooks/ws-event-dispatch');
    const { socket, handlers } = buildRecordingSocket();
    registerSocketIOHandlers(socket);
    const threadId = 't-open-turn';

    expect(readTurnOpen(threadId)).toBe(false);
    handlers['agent:status']({ threadId, data: { status: 'running' } });
    expect(readTurnOpen(threadId)).toBe(true);

    // The turn ended while its command still runs: the thread stays `running`.
    handlers['agent:result']({ threadId, data: { status: 'running', held: true } });
    expect(readTurnOpen(threadId)).toBe(false);

    // The command ended and woke the agent.
    handlers['agent:status']({ threadId, data: { status: 'running' } });
    expect(readTurnOpen(threadId)).toBe(true);
    handlers['agent:result']({ threadId, data: { status: 'completed' } });
    expect(readTurnOpen(threadId)).toBe(false);
  });
});
