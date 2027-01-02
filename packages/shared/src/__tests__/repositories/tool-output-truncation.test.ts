import { describe, test, expect, beforeEach } from 'bun:test';

import { createMessageRepository } from '../../repositories/message-repository.js';
import { createToolCallRepository } from '../../repositories/tool-call-repository.js';
import {
  COMMAND_OUTPUT_HEAD_CHARS,
  COMMAND_OUTPUT_TAIL_CHARS,
  COMMAND_OUTPUT_TRUNCATE_THRESHOLD,
  TOOL_OUTPUT_HEAD_CHARS,
  TOOL_OUTPUT_TAIL_CHARS,
  TOOL_OUTPUT_TRUNCATE_THRESHOLD,
  omittedToolOutputChars,
  truncateToolOutput,
} from '../../tool-output.js';
import {
  createTestDb,
  seedProject,
  seedThread,
  seedMessage,
  seedToolCall,
} from '../helpers/test-db.js';

/** An output of `length` characters whose start and end are recognizable. */
function longOutput(length: number): string {
  const middle = 'x'.repeat(length - 10);
  return `START${middle}--END`;
}

let deps: ReturnType<typeof createTestDb>;
let messages: ReturnType<typeof createMessageRepository>;
let toolCalls: ReturnType<typeof createToolCallRepository>;

beforeEach(() => {
  deps = createTestDb();
  messages = createMessageRepository(deps);
  toolCalls = createToolCallRepository(deps);
  seedProject(deps.db);
  seedThread(deps.db);
  seedMessage(deps.db, { id: 'm1', role: 'assistant' });
});

describe('thread reads with truncateToolOutputs', () => {
  test('an output at the threshold is returned whole, without truncation fields', async () => {
    const output = longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD);
    seedToolCall(deps.db, { id: 'tc1', output });

    const result = await messages.getThreadWithMessages('t1', undefined, {
      truncateToolOutputs: true,
    });
    const tc = result!.messages[0].toolCalls[0];
    expect(tc.output).toBe(output);
    expect(tc.outputTail).toBeNull();
    expect(tc.outputLength).toBeNull();
  });

  test('a long output comes as its head, its tail and its length', async () => {
    const output = longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 50_000);
    seedToolCall(deps.db, { id: 'tc1', output, input: '{"command":"cat big"}' });

    const result = await messages.getThreadWithMessages('t1', undefined, {
      truncateToolOutputs: true,
    });
    const tc = result!.messages[0].toolCalls[0];
    expect(tc.output).toBe(output.slice(0, TOOL_OUTPUT_HEAD_CHARS));
    expect(tc.outputTail).toBe(output.slice(output.length - TOOL_OUTPUT_TAIL_CHARS));
    expect(tc.outputTail!.endsWith('--END')).toBe(true);
    expect(tc.outputLength).toBe(output.length);
    // The input is never cut.
    expect(tc.input).toBe('{"command":"cat big"}');
  });

  test('a call without output stays without output', async () => {
    seedToolCall(deps.db, { id: 'tc1' });
    const result = await messages.getThreadWithMessages('t1', 50, { truncateToolOutputs: true });
    const tc = result!.messages[0].toolCalls[0];
    expect(tc.output).toBeNull();
    expect(tc.outputLength).toBeNull();
  });

  test('message pages cut long outputs too', async () => {
    const output = longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 1);
    seedToolCall(deps.db, { id: 'tc1', output });

    const page = await messages.getThreadMessages({
      threadId: 't1',
      limit: 10,
      truncateToolOutputs: true,
    });
    const tc = page.messages[0].toolCalls[0];
    expect(tc.output).toHaveLength(TOOL_OUTPUT_HEAD_CHARS);
    expect(tc.outputTail).toHaveLength(TOOL_OUTPUT_TAIL_CHARS);
    expect(tc.outputLength).toBe(output.length);
  });

  test('without the option the output is read whole (runner reads, forks)', async () => {
    const output = longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 50_000);
    seedToolCall(deps.db, { id: 'tc1', output });

    const result = await messages.getThreadWithMessages('t1');
    expect(result!.messages[0].toolCalls[0].output).toBe(output);
    const page = await messages.getThreadMessages({ threadId: 't1', limit: 10 });
    expect(page.messages[0].toolCalls[0].output).toBe(output);
  });

  test('the output of a command is cut shorter than that of another tool', async () => {
    const output = longOutput(COMMAND_OUTPUT_TRUNCATE_THRESHOLD + 1);
    seedToolCall(deps.db, { id: 'command', name: 'Bash', output });
    seedToolCall(deps.db, { id: 'short', name: 'Bash', output: output.slice(1) });
    seedToolCall(deps.db, { id: 'read', name: 'Read', output });

    const result = await messages.getThreadWithMessages('t1', undefined, {
      truncateToolOutputs: true,
    });
    const call = (id: string) =>
      result!.messages[0].toolCalls.find((tc: { id: string }) => tc.id === id)!;
    expect(call('command').output).toBe(output.slice(0, COMMAND_OUTPUT_HEAD_CHARS));
    expect(call('command').outputTail).toBe(output.slice(-COMMAND_OUTPUT_TAIL_CHARS));
    expect(call('command').outputLength).toBe(output.length);
    expect(call('short').output).toBe(output.slice(1));
    expect(call('short').outputLength).toBeNull();
    expect(call('read').output).toBe(output);
  });

  test('the SQL head and tail match the client helper', async () => {
    const output = longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 12_345);
    seedToolCall(deps.db, { id: 'tc1', output });

    const result = await messages.getThreadWithMessages('t1', undefined, {
      truncateToolOutputs: true,
    });
    const tc = result!.messages[0].toolCalls[0];
    const fromHelper = truncateToolOutput(output);
    expect(tc.output).toBe(fromHelper.output!);
    expect(tc.outputTail).toBe(fromHelper.outputTail!);
    expect(tc.outputLength).toBe(fromHelper.outputLength!);
  });
});

describe('getToolCallOutputInThread', () => {
  test("reads the whole output of one of the thread's calls", async () => {
    const output = longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 50_000);
    seedToolCall(deps.db, { id: 'tc1', output });
    expect(await toolCalls.getToolCallOutputInThread('t1', 'tc1')).toEqual({ output });
  });

  test('answers nothing for a call of another thread, or an unknown call', async () => {
    seedThread(deps.db, { id: 't2' });
    seedMessage(deps.db, { id: 'm2', threadId: 't2', role: 'assistant' });
    seedToolCall(deps.db, { id: 'tc2', messageId: 'm2', output: 'secret' });

    expect(await toolCalls.getToolCallOutputInThread('t1', 'tc2')).toBeUndefined();
    expect(await toolCalls.getToolCallOutputInThread('t1', 'missing')).toBeUndefined();
  });
});

describe('truncateToolOutput', () => {
  test('keeps short outputs whole and cuts long ones', () => {
    expect(truncateToolOutput(undefined)).toEqual({ output: undefined });
    expect(truncateToolOutput('short')).toEqual({ output: 'short' });

    const output = longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD + 1000);
    const cut = truncateToolOutput(output);
    expect(cut.outputTruncated).toBe(true);
    expect(cut.output).toBe(output.slice(0, TOOL_OUTPUT_HEAD_CHARS));
    expect(cut.outputTail).toBe(output.slice(-TOOL_OUTPUT_TAIL_CHARS));
    expect(omittedToolOutputChars(cut)).toBe(
      output.length - TOOL_OUTPUT_HEAD_CHARS - TOOL_OUTPUT_TAIL_CHARS,
    );
  });

  test('is idempotent on a head', () => {
    const cut = truncateToolOutput(longOutput(TOOL_OUTPUT_TRUNCATE_THRESHOLD * 3));
    expect(truncateToolOutput(cut.output)).toEqual({ output: cut.output });
  });
});
