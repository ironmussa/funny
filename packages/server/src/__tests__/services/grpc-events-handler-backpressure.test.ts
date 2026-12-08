/**
 * The events stream bounds the frames it handles at once: at the limit the
 * call is paused, and it resumes once half of them are done.
 */
import { describe, expect, test, vi } from 'bun:test';
import { EventEmitter } from 'node:events';

import { createEventsHandler } from '../../services/grpc/events-handler.js';

function fakeCall() {
  const call = new EventEmitter() as EventEmitter & {
    pause: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
  };
  call.pause = vi.fn();
  call.resume = vi.fn();
  call.write = vi.fn(() => true);
  return call;
}

const context = {
  correlationId: 'c',
  method: 'events',
  principal: { runnerId: 'r1', userId: 'u1', tenantId: null },
};

function frame(sequence: number) {
  return {
    session: { sessionEpoch: '1' },
    scope: { threadId: 't1', executionId: 'e1' },
    sequence: String(sequence),
    event: { eventType: 'agent:message', data: {} },
  };
}

describe('events handler — bounded in-flight frames', () => {
  test('pauses the call at the limit and resumes at half', async () => {
    const releases: Array<() => void> = [];
    const handler = createEventsHandler({ isActive: () => true } as any, {
      maxInFlight: 4,
      authorizeThread: () => new Promise<boolean>((resolve) => releases.push(() => resolve(true))),
      receipts: {
        accept: async (_input: unknown, apply: () => Promise<void>) => {
          await apply();
          return { kind: 'accepted', highestContiguousSequence: 1n };
        },
      } as any,
      applyEvent: async () => undefined,
      publishEvent: () => undefined,
    });
    const call = fakeCall();
    handler(call as any, context as any);

    for (let i = 1; i <= 4; i++) call.emit('data', frame(i));
    expect(call.pause).toHaveBeenCalledTimes(1);
    expect(call.resume).not.toHaveBeenCalled();

    // One done: 3 in flight, still above half.
    releases[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(call.resume).not.toHaveBeenCalled();

    // Two done: 2 in flight, at half.
    releases[1]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(call.resume).toHaveBeenCalledTimes(1);

    releases[2]();
    releases[3]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(call.pause).toHaveBeenCalledTimes(1);
  });
});
