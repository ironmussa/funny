/**
 * The events stream stores only terminal agent events: durable ones (tool
 * calls, tool output, context usage, ...) are sequenced and relayed, but no
 * one reads them back, so they take the receipt path that writes no row.
 */
import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { EventDurability } from '@funny/shared/runner-v2/events';

import { createEventsHandler, storesAgentEvent } from '../../services/grpc/events-handler.js';

const context = {
  correlationId: 'c',
  method: 'events',
  principal: { runnerId: 'r1', userId: 'u1', tenantId: null },
};

describe('storesAgentEvent', () => {
  test('stores terminal events only', () => {
    expect(storesAgentEvent(EventDurability.TERMINAL)).toBe(true);
    expect(storesAgentEvent(EventDurability.DURABLE)).toBe(false);
    expect(storesAgentEvent(EventDurability.TRANSIENT)).toBe(false);
  });
});

describe('events handler — which events take the storing path', () => {
  test('a durable event is accepted without a stored row, a terminal one with one', async () => {
    const accepted: Array<{ durable: boolean }> = [];
    const published: string[] = [];
    const handler = createEventsHandler({ isActive: () => true } as any, {
      authorizeThread: async () => true,
      receipts: {
        // The default applyEvent is not called: only what the receipt store is told matters.
        accept: async (input: { durable: boolean; sequence: bigint }) => {
          accepted.push({ durable: input.durable });
          return { kind: 'accepted', highestContiguousSequence: input.sequence };
        },
      } as any,
      publishEvent: (_ctx: unknown, event: { eventType: string }) => {
        published.push(event.eventType);
      },
    });
    const call = Object.assign(new EventEmitter(), {
      pause: () => undefined,
      resume: () => undefined,
      write: () => true,
    });
    handler(call as any, context as any);

    const send = (sequence: number, eventType: string, durability: number) =>
      call.emit('data', {
        session: { sessionEpoch: '1' },
        scope: { threadId: 't1', executionId: 'e1' },
        sequence: String(sequence),
        event: { eventType, data: {}, durability },
      });
    send(1, 'agent:tool_output', EventDurability.DURABLE);
    send(2, 'agent:result', EventDurability.TERMINAL);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(accepted.map((a) => a.durable)).toEqual([false, true]);
    expect(published).toEqual(['agent:tool_output', 'agent:result']);
  });
});
