/**
 * Reading what the runner answered to a thread message (openspec
 * thread-message-steer), an older runner included.
 */
import { describe, expect, test } from 'bun:test';

import { outcomeOfReceipt } from '../../../services/thread-messages/index.js';

const answered = (body: unknown) =>
  outcomeOfReceipt({ body: JSON.stringify(body), waitsForMachine: false });

describe('outcomeOfReceipt', () => {
  test('passes on what the runner says it did', () => {
    expect(answered({ ok: true, delivery: { kind: 'steered' } })).toEqual({ kind: 'steered' });
    expect(answered({ queued: true, delivery: { kind: 'queued', reason: 'thinking' } })).toEqual({
      kind: 'queued',
      reason: 'thinking',
    });
  });

  test('an older runner only says whether it queued the message', () => {
    expect(answered({ ok: true, queued: true })).toEqual({ kind: 'queued' });
    expect(answered({ ok: true })).toEqual({ kind: 'started' });
  });

  test('a queued message brings its id in the queue, from an older runner too', () => {
    const queued = { ok: true, queued: true, queuedMessageId: 'q1' };
    expect(answered({ ...queued, delivery: { kind: 'queued', reason: 'turn' } })).toEqual({
      kind: 'queued',
      reason: 'turn',
      messageId: 'q1',
    });
    expect(answered(queued)).toEqual({ kind: 'queued', messageId: 'q1' });
  });

  test('a message left for a sandbox without a machine is queued', () => {
    expect(outcomeOfReceipt({ body: null, waitsForMachine: true })).toEqual({
      kind: 'queued',
      reason: 'sandbox',
    });
  });

  test('an answer that cannot be read confirms nothing', () => {
    expect(outcomeOfReceipt({ body: '<html>', waitsForMachine: false })).toBeNull();
    expect(outcomeOfReceipt({ body: null, waitsForMachine: false })).toBeNull();
  });
});
