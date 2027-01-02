/**
 * A live event is shown before its receipt is on the disk, and acknowledged only
 * after: the runner deletes what is acknowledged, so one answered too early would
 * be lost with the server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { createSqliteDatabase, type DatabaseConnection } from '@funny/shared/db/connection';

import { SqlEventReceiptStore } from '../../services/grpc/event-receipts.js';
import { createEventsHandler } from '../../services/grpc/events-handler.js';

let connection: DatabaseConnection;

beforeEach(() => {
  connection = createSqliteDatabase({ mode: 'sqlite', path: ':memory:' });
  connection.sqlite!.exec(`
    CREATE TABLE runner_event_receipts (
      runner_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      execution_id TEXT NOT NULL,
      highest_contiguous_sequence TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (runner_id, execution_id)
    )
  `);
});

afterEach(() => connection.close());

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A server process on the shared database, with one runner's events stream open. */
function startServer() {
  const receipts = new SqlEventReceiptStore({
    database: connection.db,
    transaction: async (work) => work(),
    writeIntervalMs: 60_000,
  });
  const shown: string[] = [];
  const acknowledged: string[] = [];
  const handler = createEventsHandler({ isActive: () => true } as any, {
    authorizeThread: async () => true,
    sandboxOf: async () => null,
    receipts,
    publishEvent: (_context, event) => void shown.push(String(event.sequence)),
  });
  const call: any = Object.assign(new EventEmitter(), {
    pause: () => undefined,
    resume: () => undefined,
    write: (message: any) =>
      void acknowledged.push(message.accepted?.highestContiguousSequence ?? 'refused'),
  });
  handler(call, {
    correlationId: 'c',
    method: 'events',
    principal: { runnerId: 'r1', userId: 'u1', tenantId: null },
  } as any);
  const send = async (...sequences: number[]) => {
    for (const sequence of sequences) {
      call.emit('data', {
        session: { sessionEpoch: '1' },
        scope: { threadId: 't1', executionId: 'e1' },
        sequence: String(sequence),
        event: { eventType: 'agent:message', data: {}, durability: 1 },
      });
    }
    await settle();
  };
  return { receipts, shown, acknowledged, send, call };
}

test('events are shown at once and acknowledged together once stored', async () => {
  const server = startServer();
  await server.send(1);
  server.acknowledged.length = 0;
  await server.send(2, 3, 4);

  expect(server.shown).toEqual(['1', '2', '3', '4']);
  expect(server.acknowledged).toEqual([]);

  await server.receipts.flush();
  await settle();
  expect(server.acknowledged).toEqual(['4']);
});

test('an event sent again before it is stored is not shown twice', async () => {
  const server = startServer();
  await server.send(1, 2);
  await server.send(2, 3);
  expect(server.shown).toEqual(['1', '2', '3']);

  await server.receipts.flush();
  await settle();
  expect(server.acknowledged.at(-1)).toBe('3');
});

test('a server that ends before storing them takes the same events again', async () => {
  const before = startServer();
  await before.send(1, 2, 3);
  expect(before.acknowledged).toEqual(['1']);

  // Events 2 and 3 were not acknowledged, so the runner sends them to the next server.
  const after = startServer();
  await after.send(2, 3, 4);
  await after.receipts.flush();
  await settle();
  expect(after.acknowledged).not.toContain('refused');
  expect(after.acknowledged.at(-1)).toBe('4');
});

test('nothing is written to a stream that closed meanwhile', async () => {
  const server = startServer();
  await server.send(1, 2);
  server.acknowledged.length = 0;
  server.call.emit('close');
  await server.receipts.flush();
  await settle();
  expect(server.acknowledged).toEqual([]);
});
