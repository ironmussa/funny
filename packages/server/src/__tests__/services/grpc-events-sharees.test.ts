/**
 * Who hears of a change in a folder (openspec `git-repository-per-checkout`,
 * D7): its owner, with the folder's name. The people a thread is shared with
 * hear of the thread alone, never the owner's paths; nobody else hears.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { setBrowserEventSink } from '../../services/browser-events.js';
import { createEventsHandler } from '../../services/grpc/events-handler.js';
import { FakeBrowserEventSink } from '../helpers/runner-port-fakes.js';

let sink: FakeBrowserEventSink;
beforeEach(() => {
  sink = new FakeBrowserEventSink();
  setBrowserEventSink(sink);
});
afterEach(() => setBrowserEventSink(null));

const statuses = [{ threadId: 't1', dirtyFileCount: 1 }];
const checkouts = [{ key: 'p1:/home/owner/tree', changed: ['files'] }];

async function send(frame: Record<string, unknown>) {
  const handler = createEventsHandler({ isActive: () => true } as any, {
    authorizeThread: async () => true,
    sandboxOf: async () => null,
    receipts: {
      accept: async (input: any) => ({
        kind: 'accepted',
        highestContiguousSequence: input.sequence,
      }),
    } as any,
  });
  const call: any = new EventEmitter();
  call.pause = call.resume = call.write = () => {};
  const principal = { runnerId: 'r1', userId: 'owner', tenantId: null };
  handler(call, { correlationId: 'c', method: 'events', principal } as any);
  call.emit('data', { session: { sessionEpoch: '1' }, ...frame });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return sink.deliveries.map(({ target, id, event }) => ({ target, id, data: event?.data }));
}

test("a thread's notice names the folder to its owner only", async () => {
  const sent = await send({
    scope: { threadId: 't1', executionId: 'e1' },
    sequence: '1',
    event: { eventType: 'git:status', data: { statuses, checkouts } },
  });
  expect(sent).toEqual([
    { target: 'user', id: 'owner', data: { statuses, checkouts } },
    { target: 'thread-stream', id: 't1', data: { statuses } },
  ]);
});

test("a repository's notice goes to its owner alone", async () => {
  const data = { projectId: 'p1', changed: ['status'], checkouts };
  const sent = await send({ userEvent: { eventType: 'git:refs-updated', data } });
  expect(sent).toEqual([{ target: 'user', id: 'owner', data }]);
});
