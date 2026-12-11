import { describe, expect, test } from 'bun:test';

import type {
  SDKAPIRetryMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
} from '@anthropic-ai/claude-agent-sdk';

import { createActivityTracker } from '../agents/live-activity.js';

type StreamEvent = SDKPartialAssistantMessage['event'];

const partial = (event: StreamEvent, parent: string | null = null): SDKMessage => ({
  type: 'stream_event',
  event,
  parent_tool_use_id: parent,
  uuid: '00000000-0000-0000-0000-000000000000',
  session_id: 's',
});
const toolStart = (name: string) =>
  partial({
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: 't1', name, input: {} },
  });
const textStart = () =>
  partial({
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '', citations: null },
  });
const thinkingStart = () =>
  partial({
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'thinking', thinking: '', signature: '' },
  });
const json = (partialJson: string) =>
  partial({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: partialJson },
  });
const thinking = (text: string) =>
  partial({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking: text },
  });
const signature = () =>
  partial({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'signature_delta', signature: 'x'.repeat(50) },
  });
const text = (value: string) =>
  partial({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: value } });
const stop = () => partial({ type: 'content_block_stop', index: 0 });
const retry = (attempt: number, status: number | null): SDKAPIRetryMessage => ({
  type: 'system',
  subtype: 'api_retry',
  attempt,
  max_retries: 10,
  retry_delay_ms: 8000,
  error_status: status,
  error: 'server_error',
  uuid: '00000000-0000-0000-0000-000000000000',
  session_id: 's',
});

describe('createActivityTracker', () => {
  test('says at once which tool input the model starts generating', () => {
    const tracker = createActivityTracker(() => 0);
    expect(tracker.next(toolStart('Write'))).toEqual({
      type: 'activity',
      activity: { phase: 'tool_input', toolName: 'Write', chars: 0 },
    });
  });

  test('sends a growing block at most once per interval, with its size so far', () => {
    let now = 0;
    const tracker = createActivityTracker(() => now, 1000);
    tracker.next(toolStart('Write'));
    now = 400;
    expect(tracker.next(json('a'.repeat(300)))).toBeNull();
    now = 900;
    expect(tracker.next(json('b'.repeat(200)))).toBeNull();
    now = 1000;
    expect(tracker.next(json('c'.repeat(100)))?.activity).toEqual({
      phase: 'tool_input',
      toolName: 'Write',
      chars: 600,
    });
    now = 1500;
    expect(tracker.next(json('d'))).toBeNull();
  });

  test('tells thinking and text apart, and counts only the generated text', () => {
    let now = 0;
    const tracker = createActivityTracker(() => now, 1000);
    expect(tracker.next(thinkingStart())?.activity).toEqual({ phase: 'thinking', chars: 0 });
    now = 2000;
    expect(tracker.next(signature())?.activity).toEqual({ phase: 'thinking', chars: 0 });
    now = 4000;
    expect(tracker.next(thinking('hmm'))?.activity).toEqual({ phase: 'thinking', chars: 3 });
    expect(tracker.next(textStart())?.activity).toEqual({ phase: 'text', chars: 0 });
  });

  test('ignores deltas after the block stopped, and sub-agent blocks', () => {
    let now = 0;
    const tracker = createActivityTracker(() => now, 1000);
    tracker.next(textStart());
    tracker.next(stop());
    now = 5000;
    expect(tracker.next(text('late'))).toBeNull();
    expect(
      tracker.next(
        partial(
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 't2', name: 'Read', input: {} },
          },
          'task-1',
        ),
      ),
    ).toBeNull();
  });

  test('reports an API retry at once, with the HTTP status when there was one', () => {
    const tracker = createActivityTracker(() => 0);
    expect(tracker.next(retry(2, 529))?.activity).toEqual({
      phase: 'retrying',
      attempt: 2,
      maxRetries: 10,
      retryDelayMs: 8000,
      errorStatus: 529,
    });
    expect(tracker.next(retry(1, null))?.activity).not.toHaveProperty('errorStatus');
  });
});
