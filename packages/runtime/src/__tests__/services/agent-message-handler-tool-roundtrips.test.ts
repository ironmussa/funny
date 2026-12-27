// Tool calls must not pay server round trips the runner can answer itself:
// no duplicate lookup for messages this process created, and no tool-call
// fetch on tool_result when the tool name is already known.

import { describe, expect, test, vi } from 'bun:test';

import type { CLIMessage } from '@funny/core/agents';

import { AgentMessageHandler } from '../../services/agent-message-handler.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { threadEventBus } from '../../services/thread-event-bus.js';
import { buildThreadRecord, createThreadManagerFake } from '../helpers/builders.js';

const THREAD_ID = 'thread-roundtrips';

function setup(thread: Parameters<typeof buildThreadRecord>[0] = {}) {
  const state = new AgentStateTracker();
  state.threadUserIds.set(THREAD_ID, 'user-1');
  let ids = 0;
  const tm = {
    ...createThreadManagerFake(),
    getThread: vi.fn(async () =>
      buildThreadRecord({
        id: THREAD_ID,
        userId: 'user-1',
        projectId: 'p1',
        status: 'running',
        ...thread,
      }),
    ),
    updateThread: vi.fn(async () => undefined),
    insertMessage: vi.fn(async () => `msg-${++ids}`),
    updateMessage: vi.fn(async () => undefined),
    findToolCall: vi.fn(async (): Promise<{ id: string } | undefined> => undefined),
    insertToolCall: vi.fn(async () => `tc-${++ids}`),
    getToolCall: vi.fn(async (_id: string): Promise<any> => undefined),
    updateToolCallOutput: vi.fn(async () => undefined),
  };
  const emitted: any[] = [];
  const handler = new AgentMessageHandler(
    state,
    tm,
    { emit: vi.fn(), emitToUser: vi.fn((_u: string, e: any) => emitted.push(e)) },
    () => undefined,
  );
  return { state, tm, handler, emitted };
}

function toolUse(
  cliMsgId: string,
  id: string,
  name: string,
  input: Record<string, unknown> = {},
): CLIMessage {
  return {
    type: 'assistant',
    hasStableMessageId: true,
    message: { id: cliMsgId, content: [{ type: 'tool_use', id, name, input }] },
  };
}

type ResultArgs = [toolUseId: string, content: string, isError?: boolean];

/** One user message with a tool_result per entry, in order. */
function toolResults(...results: ResultArgs[]): CLIMessage {
  return {
    type: 'user',
    message: {
      content: results.map(([tool_use_id, content, is_error]) => ({
        type: 'tool_result' as const,
        tool_use_id,
        content,
        is_error,
      })),
    },
  };
}

const toolResult = (...result: ResultArgs): CLIMessage => toolResults(result);

/** Every call the handler makes to save or look up a card waits for the server (#820). */
const WAITS = { untilAnswered: true };

const DENIAL = 'Claude requested permissions to use Bash';

describe('AgentMessageHandler — tool call round trips', () => {
  test('a new tool call skips the DB duplicate lookup and the result skips the tool-call fetch', async () => {
    const { tm, handler, emitted } = setup();

    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-1', 'Read', { file_path: 'a.ts' }));
    await handler.handle(THREAD_ID, toolResult('tu-1', 'file contents'));

    expect(tm.insertToolCall).toHaveBeenCalledTimes(1);
    expect(tm.findToolCall).not.toHaveBeenCalled();
    expect(tm.getToolCall).not.toHaveBeenCalled();
    const toolCallId = await tm.insertToolCall.mock.results[0].value;
    expect(tm.updateToolCallOutput).toHaveBeenCalledWith(toolCallId, 'file contents', WAITS);
    expect(emitted.map((e) => e.type)).toEqual(['agent:tool_call', 'agent:tool_output']);
  });

  test('a tool call under a message from before a restart still checks the DB for duplicates', async () => {
    const { state, tm, handler } = setup();
    // Message known from an earlier process (not created by this one).
    state.cliToDbMsgId.set(THREAD_ID, new Map([['cli-old', 'msg-old']]));
    tm.findToolCall.mockResolvedValueOnce({ id: 'tc-old' });

    await handler.handle(THREAD_ID, toolUse('cli-old', 'tu-old', 'Read'));

    expect(tm.findToolCall).toHaveBeenCalledWith('msg-old', 'Read', '{}', WAITS);
    expect(tm.insertToolCall).not.toHaveBeenCalled();
    expect(state.processedToolUseIds.get(THREAD_ID)?.get('tu-old')).toBe('tc-old');

    // The name was recorded too, so its result needs no fetch.
    await handler.handle(THREAD_ID, toolResult('tu-old', 'ok'));
    expect(tm.getToolCall).not.toHaveBeenCalled();
  });

  test('interactive tools and unknown tool calls still read the tool-call row', async () => {
    const { state, tm, handler } = setup();

    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-ask', 'AskUserQuestion', { q: 1 }));
    const askId = await tm.insertToolCall.mock.results[0].value;
    tm.getToolCall.mockResolvedValueOnce({ name: 'AskUserQuestion', output: null });
    state.pendingUserInput.delete(THREAD_ID);
    await handler.handle(THREAD_ID, toolResult('tu-ask', 'the answer'));
    expect(tm.getToolCall).toHaveBeenCalledWith(askId, WAITS);

    // Known tool_use id whose name was lost (e.g. state restored from elsewhere).
    state.processedToolUseIds.get(THREAD_ID)!.set('tu-unknown', 'tc-unknown');
    tm.getToolCall.mockResolvedValueOnce({ name: 'Read', input: '{}' });
    await handler.handle(THREAD_ID, toolResult('tu-unknown', 'ok'));
    expect(tm.getToolCall).toHaveBeenCalledWith('tc-unknown', WAITS);
  });

  test('a tool that can change files reports the checkout changed, a read does not', async () => {
    const { handler } = setup();
    const changed: string[] = [];
    const listener = (event: { threadId: string; toolName: string }) =>
      changed.push(`${event.threadId}:${event.toolName}`);
    threadEventBus.on('git:changed', listener);
    try {
      for (const tool of ['Read', 'Edit', 'Bash']) {
        await handler.handle(THREAD_ID, toolUse(`cli-${tool}`, `tu-${tool}`, tool));
        await handler.handle(THREAD_ID, toolResult(`tu-${tool}`, 'ok'));
      }
    } finally {
      threadEventBus.off('git:changed', listener);
    }
    expect(changed).toEqual([`${THREAD_ID}:Edit`, `${THREAD_ID}:Bash`]);
  });

  // An automation's thread waited forever after its agent searched the source for these words.
  test.each([
    ['Claude, a command that worked', { provider: 'claude' }, false, false],
    ['Claude, a tool that reports no error field', { provider: 'claude' }, undefined, false],
    ['Claude, a denied call', { provider: 'claude' }, true, true],
    ['a read-only thread, a failed command', { provider: 'claude', readOnly: 1 }, true, false],
    ['a provider that marks no error', { provider: 'codex' }, undefined, true],
  ])('words of a denial in a result: %s', async (_what, thread, isError, waits) => {
    const { state, handler } = setup(thread);
    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-1', 'Bash', { command: 'rg denied' }));
    await handler.handle(THREAD_ID, toolResult('tu-1', DENIAL, isError));
    expect(state.pendingPermissionRequest.has(THREAD_ID)).toBe(waits);
  });

  test('a permission denial on a known tool fetches the input it needs', async () => {
    const { state, tm, handler } = setup();

    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-w', 'Bash', { command: 'rm x' }));
    const id = await tm.insertToolCall.mock.results[0].value;
    tm.getToolCall.mockResolvedValueOnce({ name: 'Bash', input: '{"command":"rm x"}' });

    await handler.handle(THREAD_ID, toolResult('tu-w', DENIAL, true));

    expect(tm.getToolCall).toHaveBeenCalledWith(id);
    expect(state.pendingPermissionRequest.get(THREAD_ID)).toMatchObject({
      toolName: 'Bash',
      toolUseId: 'tu-w',
    });
  });

  test.each([
    ['the thread still waits for the user', 'AskUserQuestion', 'any text', 'question', null],
    ['the SDK prompt of a question', 'AskUserQuestion', 'Answer questions?', undefined, null],
    ['the SDK prompt of a plan', 'ExitPlanMode', ' Exit plan mode?\n', undefined, null],
    ['the user already answered', 'ExitPlanMode', 'late text', undefined, 'the answer'],
  ] as const)(
    'an automatic denial is neither saved nor emitted: %s',
    async (_what, tool, output, pending, stored) => {
      const { state, tm, handler, emitted } = setup();
      await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-ask', tool));
      if (!pending) state.pendingUserInput.delete(THREAD_ID);
      tm.getToolCall.mockResolvedValue({ name: tool, output: stored });

      await handler.handle(THREAD_ID, toolResult('tu-ask', output));

      expect(tm.updateToolCallOutput).not.toHaveBeenCalled();
      expect(emitted.some((event) => event.type === 'agent:tool_output')).toBe(false);
      expect(state.pendingUserInput.get(THREAD_ID)).toBe(pending);
    },
  );

  test('every result of one message is saved and emitted, in order', async () => {
    const { tm, handler, emitted } = setup();
    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-1', 'Read'));
    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-2', 'Grep'));
    const [first, second] = await Promise.all(tm.insertToolCall.mock.results.map((r) => r.value));

    await handler.handle(THREAD_ID, toolResults(['tu-1', 'one'], ['tu-2', 'two']));

    expect(tm.updateToolCallOutput.mock.calls as unknown[]).toEqual([
      [first, 'one', WAITS],
      [second, 'two', WAITS],
    ]);
    expect(
      emitted.filter((event) => event.type === 'agent:tool_output').map((event) => event.data),
    ).toEqual([
      { toolCallId: first, output: 'one' },
      { toolCallId: second, output: 'two' },
    ]);
  });

  test('a denied tool that can change files does not report the checkout changed', async () => {
    const { handler } = setup();
    const changed: string[] = [];
    const listener = (event: { toolName: string }) => changed.push(event.toolName);
    threadEventBus.on('git:changed', listener);
    try {
      await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-1', 'Bash', { command: 'rm x' }));
      await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-2', 'Edit'));
      await handler.handle(THREAD_ID, toolResults(['tu-1', DENIAL, true], ['tu-2', 'ok']));
    } finally {
      threadEventBus.off('git:changed', listener);
    }
    expect(changed).toEqual(['Edit']);
  });

  test.each([
    ['a new call', 'tu-2'],
    ['the denied call itself', 'tu-1'],
  ])('a later result clears the pending request: %s', async (_what, laterId) => {
    const { state, handler } = setup();
    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-1', 'Bash', { command: 'rm x' }));
    await handler.handle(THREAD_ID, toolResult('tu-1', DENIAL, true));
    expect(state.pendingPermissionRequest.has(THREAD_ID)).toBe(true);

    await handler.handle(THREAD_ID, toolUse('cli-2', laterId, 'Bash', { command: 'ls' }));
    await handler.handle(THREAD_ID, toolResult(laterId, 'ok'));
    expect(state.pendingPermissionRequest.has(THREAD_ID)).toBe(false);
  });

  describe('a denied call beside others at the end of the turn', () => {
    const DENIED: ResultArgs = ['tu-bash', DENIAL, true];
    const READ: ResultArgs = ['tu-read', 'file contents', false];
    const success: CLIMessage = {
      ...{ type: 'result', subtype: 'success', is_error: false, session_id: 's1' },
      ...{ duration_ms: 1, num_turns: 1, total_cost_usd: 0 },
    };

    /** A turn whose Bash and Read calls started together. */
    async function parallelCalls() {
      const ctx = setup();
      const { tm, handler, emitted } = ctx;
      tm.getToolCall.mockResolvedValue({ name: 'Bash', input: '{"command":"rm x"}' });
      await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-bash', 'Bash', { command: 'rm x' }));
      await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-read', 'Read'));
      const end = async () => {
        await handler.handle(THREAD_ID, success);
        return emitted.find((event) => event.type === 'agent:result').data;
      };
      return { ...ctx, end };
    }

    test.each([
      ['denied first, one message', [toolResults(DENIED, READ)]],
      ['denied last, one message', [toolResults(READ, DENIED)]],
      ['denied first, two messages', [toolResults(DENIED), toolResults(READ)]],
      ['denied last, two messages', [toolResults(READ), toolResults(DENIED)]],
    ])('a parallel call that worked keeps the wait: %s', async (_what, messages) => {
      const { handler, end } = await parallelCalls();
      for (const message of messages) await handler.handle(THREAD_ID, message);
      expect(await end()).toMatchObject({
        status: 'waiting',
        waitingReason: 'permission',
        permissionRequest: { toolName: 'Bash', toolInput: 'rm x' },
      });
    });

    test('a call started after the denial that works ends the turn completed', async () => {
      const { handler, end } = await parallelCalls();
      await handler.handle(THREAD_ID, toolResults(DENIED, READ));
      await handler.handle(THREAD_ID, toolUse('cli-2', 'tu-next', 'Grep'));
      await handler.handle(THREAD_ID, toolResult('tu-next', 'found', false));
      const result = await end();
      expect(result.status).toBe('completed');
      expect(result.waitingReason).toBeUndefined();
    });

    test('a later denial of a call whose name is unknown keeps the wait', async () => {
      const { state, tm, handler, end } = await parallelCalls();
      await handler.handle(THREAD_ID, toolResults(DENIED));
      state.processedToolUseIds.get(THREAD_ID)!.set('tu-unknown', 'tc-unknown');
      tm.getToolCall.mockResolvedValue(undefined);
      await handler.handle(THREAD_ID, toolResult('tu-unknown', DENIAL, true));
      expect(await end()).toMatchObject({
        status: 'waiting',
        permissionRequest: { toolName: 'Bash' },
      });
    });
  });

  test('a confirmEdit tool call alone shows no card: the provider names the request it waits on', async () => {
    const { state, tm, handler, emitted } = setup();
    tm.getThread.mockResolvedValue(
      buildThreadRecord({
        ...{ id: THREAD_ID, userId: 'user-1', projectId: 'p1', status: 'running' },
        permissionMode: 'confirmEdit',
      }),
    );
    await handler.handle(THREAD_ID, toolUse('cli-1', 'tu-1', 'Bash', { command: 'git status' }));
    expect(state.pendingPermissionRequest.has(THREAD_ID)).toBe(false);
    expect(emitted.some((event) => event.type === 'agent:status')).toBe(false);

    await handler.handle(THREAD_ID, {
      ...{ type: 'permission_request', requestId: 'req-1', toolCallId: 'tu-1' },
      ...{ toolName: 'Bash', toolInput: 'git status', canAlwaysAllow: true, canDeny: true },
      transport: 'codex-acp',
    });
    expect(emitted.at(-1)).toMatchObject({
      type: 'agent:status',
      data: {
        status: 'waiting',
        waitingReason: 'permission',
        pendingPermissionRequest: { requestId: 'req-1', toolName: 'Bash', toolInput: 'git status' },
      },
    });
  });

  describe('changed-files summary at turn end', () => {
    function withThread(pages: any[]) {
      const ctx = setup();
      const getThreadWithMessages = vi.fn(async () => pages.shift());
      ctx.tm.getThreadWithMessages = getThreadWithMessages;
      return { ...ctx, getThreadWithMessages };
    }
    const load = (handler: AgentMessageHandler) => handler['loadLatestTurn'](THREAD_ID);
    const LIMIT = AgentMessageHandler.LATEST_TURN_WINDOW;

    test('loads only the newest window when it contains the latest user message', async () => {
      const page = { hasMore: true, messages: [{ role: 'user' }, { role: 'assistant' }] };
      const { handler, getThreadWithMessages } = withThread([page]);
      expect(await load(handler)).toBe(page);
      expect(getThreadWithMessages).toHaveBeenCalledTimes(1);
      expect(getThreadWithMessages).toHaveBeenCalledWith(THREAD_ID, LIMIT);
    });

    test('pages the turn from the latest user message when it started before the window', async () => {
      const lastUser = { id: 'u', role: 'user', timestamp: 't1' };
      const { handler, tm, getThreadWithMessages } = withThread([
        { hasMore: true, messages: [{ role: 'assistant' }], lastUserMessage: lastUser },
      ]);
      const getThreadMessages = vi.fn(async (opts: { cursor?: string }) =>
        opts.cursor === 't1'
          ? { messages: [{ id: 'a1', timestamp: 't2' }], hasMore: true, hasMoreAfter: true }
          : { messages: [{ id: 'a2', timestamp: 't3' }], hasMore: true, hasMoreAfter: false },
      );
      tm.getThreadMessages = getThreadMessages as any;

      const turn = await load(handler);

      expect(turn.messages.map((m: { id: string }) => m.id)).toEqual(['u', 'a1', 'a2']);
      // Never the whole history in one answer.
      expect(getThreadWithMessages).toHaveBeenCalledTimes(1);
      expect(getThreadMessages).toHaveBeenNthCalledWith(1, {
        threadId: THREAD_ID,
        cursor: 't1',
        limit: expect.any(Number),
        direction: 'after',
      });
      expect(getThreadMessages).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ cursor: 't2' }),
      );
    });

    test('a window that already holds the whole thread needs no second fetch', async () => {
      const page = { hasMore: false, messages: [{ role: 'assistant' }] };
      const { handler, getThreadWithMessages } = withThread([page]);
      expect(await load(handler)).toBe(page);
      expect(getThreadWithMessages).toHaveBeenCalledTimes(1);
    });
  });
});
