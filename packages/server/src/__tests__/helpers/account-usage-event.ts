/**
 * An `agent:account` event as a runner sends it over gRPC, handled by the real
 * events handler: the way a usage reading reaches the server.
 */
import { EventEmitter } from 'node:events';

import type { JsonObject } from '@bufbuild/protobuf';
import { EventDurability } from '@funny/shared/runner-v2/events';

import { createEventsHandler } from '../../services/grpc/events-handler.js';

/** What the runner says of a login: its 5-hour window, unless `windows` says otherwise. */
export function accountEvent(
  utilization: number | null,
  resetsAt: string | null,
  over: JsonObject = {},
): JsonObject {
  return {
    provider: 'claude',
    profileId: null,
    profileName: null,
    account: { email: 'a@example.com' },
    usage: { windows: [{ key: 'five_hour', utilization, resetsAt }] },
    ...over,
  };
}

/** Send `data` as an `agent:account` event of a runner of `userId`, and wait until it was handled. */
export async function sendAccountEvent(
  userId: string,
  data: JsonObject,
  opts: { eventType?: string; authorized?: boolean; occurredAt?: Date; sandbox?: boolean } = {},
): Promise<void> {
  const handler = createEventsHandler({ isActive: () => true } as any, {
    authorizeThread: async () => opts.authorized ?? true,
    receipts: {
      accept: async (input: { sequence: bigint }) => ({
        kind: 'accepted',
        highestContiguousSequence: input.sequence,
      }),
    } as any,
    publishEvent: () => undefined,
    sandboxOf: async () => (opts.sandbox ? { threadId: 't1', desktop: false } : null),
  });
  // The handler answers once it is done with the event.
  await new Promise<void>((resolve) => {
    const call = Object.assign(new EventEmitter(), {
      pause: () => undefined,
      resume: () => undefined,
      write: () => {
        resolve();
        return true;
      },
    });
    handler(
      call as any,
      {
        correlationId: 'c',
        method: 'events',
        principal: { runnerId: 'r1', userId, tenantId: null },
      } as any,
    );
    call.emit('data', {
      session: { sessionEpoch: '1' },
      scope: { threadId: 't1', executionId: 'e1' },
      sequence: '1',
      event: {
        eventType: opts.eventType ?? 'agent:account',
        data,
        durability: EventDurability.DURABLE,
        ...(opts.occurredAt
          ? {
              occurredAt: {
                seconds: String(Math.floor(opts.occurredAt.getTime() / 1000)),
                nanos: 0,
              },
            }
          : null),
      },
    });
  });
}
