/**
 * Events of one execution are accepted in the order they arrive, however long
 * the check of each one takes. One that overtook another was refused as out of
 * order, and with it the rest of the turn: the browser showed the agent's
 * answer only after a refresh.
 */
import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import type { AcceptInput, EventAcceptance } from '../../services/grpc/event-receipts.js';
import { createEventsHandler } from '../../services/grpc/events-handler.js';

const context = {
  correlationId: 'c',
  method: 'events',
  principal: { runnerId: 'r1', userId: 'u1', tenantId: null },
};

/** Refuses a sequence that does not follow the last one, like the stored receipts. */
function contiguousReceipts() {
  const highest = new Map<string, bigint>();
  return {
    accept: async (input: AcceptInput, apply: () => Promise<void>): Promise<EventAcceptance> => {
      const last = highest.get(input.scope.executionId) ?? 0n;
      if (input.sequence !== last + 1n) {
        return { kind: 'out_of_order', highestContiguousSequence: last };
      }
      highest.set(input.scope.executionId, input.sequence);
      await apply();
      return { kind: 'accepted', highestContiguousSequence: input.sequence };
    },
  };
}

/** Sends events whose thread checks take `delays` ms, and returns what was published. */
async function publishWithDelays(delays: Array<number | 'fails'>, executions = ['e1']) {
  const published: string[] = [];
  const checks = [...delays];
  const handler = createEventsHandler({ isActive: () => true } as any, {
    authorizeThread: async () => {
      const delay = checks.shift() ?? 0;
      if (delay === 'fails') throw new Error('database unavailable');
      await new Promise((resolve) => setTimeout(resolve, delay));
      return true;
    },
    sandboxOf: async () => null,
    receipts: contiguousReceipts() as any,
    applyEvent: async () => undefined,
    publishEvent: (_context, event) =>
      void published.push(`${event.scope.executionId}:${event.sequence}`),
  });
  const answers: any[] = [];
  const answered = new Promise<void>((resolve) => {
    const call: any = Object.assign(new EventEmitter(), {
      pause: () => undefined,
      resume: () => undefined,
      write: (message: unknown) => {
        answers.push(message);
        if (answers.length === delays.length) resolve();
      },
    });
    handler(call, context as any);
    const sent = new Map<string, number>();
    delays.forEach((_, index) => {
      const executionId = executions[index % executions.length];
      const sequence = (sent.get(executionId) ?? 0) + 1;
      sent.set(executionId, sequence);
      call.emit('data', {
        session: { sessionEpoch: '1' },
        scope: { threadId: 't1', executionId },
        sequence: String(sequence),
        event: { eventType: 'agent:message', data: {} },
      });
    });
  });
  await answered;
  return { published, answers };
}

describe('order of the events of an execution', () => {
  test('a slow check does not let the next event overtake', async () => {
    const { published, answers } = await publishWithDelays([20, 0, 5, 0]);
    expect(published).toEqual(['e1:1', 'e1:2', 'e1:3', 'e1:4']);
    expect(answers.filter((answer) => answer.gap)).toEqual([]);
  });

  test('a slow execution does not hold back another', async () => {
    const { published } = await publishWithDelays([30, 0], ['slow', 'fast']);
    expect(published).toEqual(['fast:1', 'slow:1']);
  });

  test('a check that fails is answered, and the ones after it too', async () => {
    const { published, answers } = await publishWithDelays([0, 'fails', 0]);
    expect(published).toEqual(['e1:1']);
    expect(answers[1].failure.retryable).toBe(true);
    // The runner sends again from the event that was not taken.
    expect(answers[2].gap.earliestAvailableSequence).toBe('2');
  });
});
