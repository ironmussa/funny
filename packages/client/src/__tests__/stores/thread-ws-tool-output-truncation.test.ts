/**
 * A live `agent:tool_output` keeps a long output as a head and a tail, as the
 * server's thread pages hold it (`@funny/shared/tool-output`), so a long-running
 * thread does not hold every whole output in its payload.
 */

import { describe, test, expect, vi, mock } from 'bun:test';

import {
  TOOL_OUTPUT_HEAD_CHARS,
  TOOL_OUTPUT_TAIL_CHARS,
  TOOL_OUTPUT_TRUNCATE_THRESHOLD,
} from '@funny/shared/tool-output';

import { attachThreadIndex, buildThreadWithMessages } from '@/data/threads/testing';
import { composeTruncatedOutput, formatOutputSize } from '@/lib/tool-output-view';

mock.module('@/stores/thread-machine-bridge', () => ({
  invalidateThreadData: vi.fn(),
  transitionThreadStatus: vi.fn(
    (_id: string, evt: { status?: string }, current: string) => evt.status ?? current,
  ),
  wsEventToMachineEvent: vi.fn(),
}));

mock.module('@/stores/thread-read-store', () => ({
  useThreadReadStore: { getState: () => ({ markRead: vi.fn() }) },
}));

mock.module('@/stores/thread-store-internals', () => ({
  bufferWSEvent: vi.fn(),
  getNavigate: vi.fn(),
  getProjectIdForThread: vi.fn(() => null),
  getUrlThreadId: () => null,
  setUrlThreadId: vi.fn(),
  setThreadSelectListener: vi.fn(),
  ThreadStoreInternals: vi.fn(),
  getSelectGeneration: vi.fn(),
  nextSelectGeneration: vi.fn(),
  invalidateSelectThread: vi.fn(),
  getSelectingThreadId: vi.fn(),
  setSelectingThreadId: vi.fn(),
  getBufferedInitInfo: vi.fn(),
  setBufferedInitInfo: vi.fn(),
  getAndClearWSBuffer: vi.fn(),
  clearWSBuffer: vi.fn(),
  rebuildThreadProjectIndex: vi.fn(),
  setAppNavigate: vi.fn(),
  notifyThreadSelected: vi.fn(),
  setClearThreadSelection: vi.fn(),
  clearThreadSelection: vi.fn(),
}));

mock.module('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const { handleWSToolOutput } = await import('@/stores/thread-ws-handlers');

const THREAD_ID = 'thread-1';

function makeStore() {
  const activeThread = buildThreadWithMessages({
    id: THREAD_ID,
    status: 'running',
    messages: [
      {
        id: 'm1',
        threadId: THREAD_ID,
        role: 'assistant',
        content: '',
        timestamp: new Date().toISOString(),
        toolCalls: [{ id: 'tc1', messageId: 'm1', name: 'Bash', input: '{}' }],
      },
    ],
  });
  const state: any = attachThreadIndex(
    {
      selectedThreadId: THREAD_ID,
      threadDataById: { [THREAD_ID]: activeThread },
      activeThread,
      setupProgressByThread: {},
      loadThreadsForProject: vi.fn(),
    },
    {
      threadsById: { [THREAD_ID]: activeThread },
      threadIdsByProject: { p1: [THREAD_ID] },
      scratchThreadIds: [],
      threadTotalByProject: { p1: 1 },
      scratchThreadTotal: 0,
    },
  );
  const get = () => state;
  const set = (partial: any) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial);
  };
  const toolCall = () => state.threadDataById[THREAD_ID].messages[0].toolCalls[0];
  return { get, set, toolCall };
}

describe('handleWSToolOutput truncation', () => {
  test('keeps a short output whole', () => {
    const { get, set, toolCall } = makeStore();
    handleWSToolOutput(get, set, THREAD_ID, { toolCallId: 'tc1', output: 'ok' });
    expect(toolCall().output).toBe('ok');
    expect(toolCall().outputTruncated).toBeUndefined();
  });

  test('keeps a long output as its head, its tail and its length', () => {
    const { get, set, toolCall } = makeStore();
    const output = `BEGIN${'y'.repeat(TOOL_OUTPUT_TRUNCATE_THRESHOLD * 5)}FINISH`;
    handleWSToolOutput(get, set, THREAD_ID, { toolCallId: 'tc1', output });

    const tc = toolCall();
    expect(tc.output).toBe(output.slice(0, TOOL_OUTPUT_HEAD_CHARS));
    expect(tc.outputTail).toBe(output.slice(-TOOL_OUTPUT_TAIL_CHARS));
    expect(tc.outputTail.endsWith('FINISH')).toBe(true);
    expect(tc.outputTruncated).toBe(true);
    expect(tc.outputLength).toBe(output.length);
  });

  test('a later short output clears an earlier truncation', () => {
    const { get, set, toolCall } = makeStore();
    handleWSToolOutput(get, set, THREAD_ID, {
      toolCallId: 'tc1',
      output: 'z'.repeat(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 1),
    });
    handleWSToolOutput(get, set, THREAD_ID, { toolCallId: 'tc1', output: 'done' });
    expect(toolCall().output).toBe('done');
    expect(toolCall().outputTail).toBeUndefined();
    expect(toolCall().outputTruncated).toBeUndefined();
  });
});

describe('composeTruncatedOutput', () => {
  test('joins head, marker and tail; leaves a whole output alone', () => {
    const marker = (size: string) => `[${size} omitted]`;
    expect(composeTruncatedOutput({ output: 'whole' }, marker)).toBe('whole');
    expect(
      composeTruncatedOutput(
        { output: 'head', outputTail: 'tail', outputTruncated: true, outputLength: 4096 },
        marker,
      ),
    ).toBe('head\n\n[4 KB omitted]\n\ntail');
  });

  test('formats sizes', () => {
    expect(formatOutputSize(500)).toBe('500 B');
    expect(formatOutputSize(34 * 1024)).toBe('34 KB');
    expect(formatOutputSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });
});
