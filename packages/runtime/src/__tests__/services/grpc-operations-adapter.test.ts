import { describe, expect, test } from 'bun:test';

import { wireValueOf } from '@funny/shared/runner-data-operations';

import {
  mapRunnerOperation,
  mapRunnerOperationOutcome,
} from '../../services/grpc-operations-adapter.js';

// What each operation sends for each kind of body is in
// `grpc-operations-samples.test.ts` (and, per catalog entry, in shared's
// `runner-data-operations.test.ts`). These are the cases with a rule to explain.

describe('GrpcOperationsAdapter mapping', () => {
  test('a watcher update sends the due time it expects, and nothing when there is none', () => {
    expect(
      mapRunnerOperation('data:watcher_update', {
        payload: { id: 'w1', patch: { status: 'fired' }, expectedNextWakeAt: 300000 },
      }),
    ).toEqual({
      kind: 'watcherUpdate',
      value: { watcherId: 'w1', patch: { status: 'fired' }, expectedNextWakeAtMs: '300000' },
    });
    expect(
      mapRunnerOperation('data:watcher_update', { payload: { id: 'w1', patch: {} } }).value,
    ).toEqual({ watcherId: 'w1', patch: {} });
  });

  test('falls back to the input as payload and fills operation defaults', () => {
    expect(mapRunnerOperation('data:insert_tool_call', { toolCallId: 'tc1' })).toEqual({
      kind: 'insertToolCall',
      value: { toolCallId: 'tc1' },
    });
    expect(mapRunnerOperation('data:get_github_token', {})).toEqual({
      kind: 'getGithubToken',
      value: { projectId: '' },
    });
    expect(mapRunnerOperation('data:get_thread_messages', { threadId: 't1' })).toEqual({
      kind: 'getThreadMessages',
      value: { threadId: 't1', direction: 1 },
    });
  });

  test('projects legacy and principal-derived fields before protobuf encoding', () => {
    expect(
      mapRunnerOperation('data:insert_message', {
        payload: {
          threadId: 'thread-1',
          role: 'assistant',
          content: 'hello',
          images: ['a'],
          ignored: undefined,
          notAField: 'dropped',
        },
      }).value,
    ).toEqual({
      threadId: 'thread-1',
      role: 'assistant',
      content: 'hello',
      imagesJson: ['a'],
    });
    expect(
      mapRunnerOperation('data:create_permission_rule', {
        payload: {
          userId: 'untrusted',
          projectPath: '/repo',
          toolName: 'Bash',
          decision: 'allow',
        },
      }).value,
    ).toEqual({ projectPath: '/repo', toolName: 'Bash', decision: 'allow' });
  });

  test('replaces unpaired UTF-16 surrogates before protobuf encoding', () => {
    expect(
      mapRunnerOperation('data:update_tool_call_output', {
        payload: { toolCallId: 'tool-1', output: `before\uD800-middle-\uDFFF-after-😀` },
      }).value,
    ).toEqual({
      toolCallId: 'tool-1',
      output: 'before�-middle-�-after-😀',
    });
  });

  test('normalizes every JS value kind to protobuf JSON', () => {
    const date = new Date('2026-01-02T03:04:05.000Z');
    expect(
      wireValueOf('updateThread', {
        missing: undefined,
        nil: null,
        yes: true,
        no: false,
        text: `lone\uD800`,
        count: 42,
        infinite: Number.POSITIVE_INFINITY,
        notANumber: Number.NaN,
        big: 12345678901234567890n,
        at: date,
        list: [1, undefined, Number.NEGATIVE_INFINITY, 'x', [2n]],
        nested: { inner: { when: date, dropped: undefined }, fn: () => 1, sym: Symbol('s') },
      }),
    ).toEqual({
      nil: null,
      yes: true,
      no: false,
      text: 'lone�',
      count: 42,
      infinite: null,
      notANumber: null,
      big: '12345678901234567890',
      at: '2026-01-02T03:04:05.000Z',
      list: [1, null, null, 'x', ['2']],
      nested: { inner: { when: '2026-01-02T03:04:05.000Z' } },
    });
  });

  test('maps all supported outcome envelopes back to facade results', () => {
    expect(
      mapRunnerOperationOutcome('getThread', {
        thread: { value: { id: 'thread-1' } },
      }),
    ).toEqual({ type: 'data:get_thread_response', thread: { id: 'thread-1' } });
    expect(
      mapRunnerOperationOutcome('insertMessage', {
        insertedRecord: { id: 'message-1' },
      }),
    ).toEqual({ messageId: 'message-1' });
    expect(
      mapRunnerOperationOutcome('insertToolCall', {
        insertedRecord: { id: 'tool-1' },
      }),
    ).toEqual({ toolCallId: 'tool-1' });
    expect(
      mapRunnerOperationOutcome('deleteMessagesAfter', {
        deletedRecords: { count: '3' },
      }),
    ).toEqual({ deletedCount: 3 });
    expect(mapRunnerOperationOutcome('custom', { operationResponse: { value: 1 } })).toEqual({
      value: 1,
    });
  });
});
