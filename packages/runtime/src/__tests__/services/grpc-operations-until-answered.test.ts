/**
 * Issue #820: an operation sent `untilAnswered` is sent again with the same
 * idempotency key until the server answers, and its caller is never told of a
 * failure for a write that is saved later (#193).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import { FailureCode } from '@funny/shared/runner-v2/common';
import { advanceTimersByTimeAsync, expectRejection } from '@funny/test-kit';

import { log } from '../../lib/logger.js';
import { GrpcOperationOutbox } from '../../services/grpc-operation-outbox.js';
import { GrpcOperationsAdapter } from '../../services/grpc-operations-adapter.js';
import type { RunnerGrpcWireMessage } from '../../services/grpc-runner-client.js';

describe('GrpcOperationsAdapter untilAnswered', () => {
  let adapter: GrpcOperationsAdapter;
  let outbox: GrpcOperationOutbox;
  const send = vi.fn((_name: 'operations', _message: RunnerGrpcWireMessage) => true);
  const insert = () =>
    adapter.request(
      'data:insert_message',
      { payload: { threadId: 't1', role: 'assistant', content: 'hello' } },
      { untilAnswered: true },
    );
  const sent = (index: number) => send.mock.calls.at(index)![1];
  const answer = (outcome: RunnerGrpcWireMessage, index = -1) =>
    adapter.receive({ correlationId: sent(index).metadata.correlationId, ...outcome });
  const saved = { success: { insertedRecord: { id: 'message-1' } } };
  const refusal = (code: FailureCode, retryable: boolean) => ({
    failure: { code, message: 'refused', retryable },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    send.mockReset().mockReturnValue(true);
    outbox = new GrpcOperationOutbox(':memory:');
    adapter = new GrpcOperationsAdapter({ send }, outbox);
  });

  afterEach(() => {
    adapter.shutdown();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  test('an unanswered write is sent again with its key, payload and a new deadline', async () => {
    const result = insert();
    await advanceTimersByTimeAsync(16_000);
    expect(send).toHaveBeenCalledTimes(2);
    const { deadline: firstDeadline, ...first } = sent(0).metadata;
    const { deadline: secondDeadline, ...second } = sent(1).metadata;
    expect(second).toEqual(first);
    expect(sent(1).insertMessage).toEqual(sent(0).insertMessage);
    expect(Date.parse(secondDeadline) - Date.parse(firstDeadline)).toBe(16_000);

    answer(saved);
    await expect(result).resolves.toEqual({ messageId: 'message-1' });
    expect(outbox.pending()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a write made with no session is delivered after a reconnection minutes later', async () => {
    send.mockReturnValue(false);
    const result = insert();
    await advanceTimersByTimeAsync(5 * 60_000);
    send.mockReturnValue(true);
    adapter.activated();
    expect(sent(-1).metadata.idempotencyKey).toBe(sent(0).metadata.idempotencyKey);
    answer(saved);
    await expect(result).resolves.toEqual({ messageId: 'message-1' });
  });

  test('a write whose session is lost between tries goes out with the next one', async () => {
    const result = insert();
    send.mockReturnValue(false);
    await advanceTimersByTimeAsync(2 * 60_000);
    send.mockReturnValue(true);
    adapter.activated();
    answer(saved);
    await expect(result).resolves.toEqual({ messageId: 'message-1' });
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each([FailureCode.DEADLINE_EXCEEDED, FailureCode.UNAVAILABLE])(
    'a retryable failure (%s) keeps the row and is tried again',
    async (code) => {
      const result = insert();
      answer(refusal(code, true));
      expect(outbox.pending()).toHaveLength(1);
      await advanceTimersByTimeAsync(1_000);
      expect(send).toHaveBeenCalledTimes(2);
      answer(saved);
      await expect(result).resolves.toEqual({ messageId: 'message-1' });
      expect(outbox.pending()).toEqual([]);
    },
  );

  test.each([
    FailureCode.INVALID_ARGUMENT,
    FailureCode.PERMISSION_DENIED,
    FailureCode.CONFLICT,
    FailureCode.INTERNAL,
  ])('a non-retryable failure (%s) rejects at once and is never sent again', async (code) => {
    const result = expectRejection(insert(), 'refused');
    answer(refusal(code, false));
    await result;
    expect(outbox.pending()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    adapter.activated();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('a late answer to an earlier try settles the write once', async () => {
    const result = insert();
    await advanceTimersByTimeAsync(15_500);
    answer(saved, 0);
    await expect(result).resolves.toEqual({ messageId: 'message-1' });
    expect(outbox.pending()).toEqual([]);
    await advanceTimersByTimeAsync(60_000);
    adapter.activated();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('the late refusal of a try already given up does not add another try', async () => {
    void insert().catch(() => {});
    await advanceTimersByTimeAsync(15_500);
    answer(refusal(FailureCode.DEADLINE_EXCEEDED, true), 0);
    await advanceTimersByTimeAsync(500);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['the wait for the answer', 5_000],
    ['the backoff', 15_500],
  ])('a shutdown during %s ends the wait and leaves the row', async (_name, elapsed) => {
    const row = vi.spyOn(outbox, 'close').mockImplementation(() => {});
    const result = expectRejection(insert(), 'transport shut down');
    await advanceTimersByTimeAsync(elapsed);
    adapter.shutdown();
    await result;
    expect(vi.getTimerCount()).toBe(0);
    expect(outbox.pending()).toHaveLength(1);
    row.mockRestore();
  });

  test('a long outage does not use up the attempts of the row for the next process', async () => {
    vi.spyOn(outbox, 'close').mockImplementation(() => {});
    const result = expectRejection(insert(), 'transport shut down');
    await advanceTimersByTimeAsync(60 * 60_000);
    // A reconnection must not drop the row of a write that still waits either.
    adapter.activated();
    adapter.shutdown();
    await result;
    expect([...outbox.replayable()]).toHaveLength(1);
  });

  test('a row of an earlier process survives a retryable failure', () => {
    outbox.enqueue({
      idempotencyKey: 'left-behind',
      operationKind: 'insertMessage',
      payload: { threadId: 't1', role: 'assistant', content: 'hello' },
    });
    adapter.activated();
    answer(refusal(FailureCode.UNAVAILABLE, true));
    expect(outbox.get('left-behind')).not.toBeNull();
    adapter.activated();
    answer(saved);
    expect(outbox.get('left-behind')).toBeNull();
  });

  test('an outage is one warning, however many writes and tries it takes', async () => {
    const warn = vi.spyOn(log, 'warn');
    const results = [insert(), insert()];
    await advanceTimersByTimeAsync(10 * 60_000);
    expect(warn).toHaveBeenCalledTimes(1);
    answer(saved, 0);
    answer(saved, 1);
    await Promise.all(results);
  });

  test('a server that answers only "try again" is given up on after ten minutes', async () => {
    send.mockImplementation((_name, message) => {
      const { correlationId } = message.metadata;
      queueMicrotask(() =>
        adapter.receive({ correlationId, ...refusal(FailureCode.UNAVAILABLE, true) }),
      );
      return true;
    });
    let settled = false;
    const result = expectRejection(insert(), 'kept refusing').then(() => (settled = true));
    await advanceTimersByTimeAsync(9 * 60_000);
    expect(settled).toBe(false);
    await advanceTimersByTimeAsync(2 * 60_000);
    await result;
    expect(outbox.pending()).toEqual([]);
  });
});
