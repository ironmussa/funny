/**
 * The runner writes a receipt without waiting for the disk
 * (`GrpcEventReplayStore.acknowledge`), nor for it on an event that is not
 * terminal (`append`), so a power cut can lose the last ones.
 * Here the runner restarts from its database as it was before the receipts, and
 * its publisher sends the events again to the server's events handler with the
 * SQL receipt store: nothing may be applied or relayed twice.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSqliteDatabase, type DatabaseConnection } from '@funny/shared/db/connection';
import { GrpcEventReplayStore } from '@ironmussa/funny-runtime/services/grpc-event-replay-store';
import {
  RunnerEventPublisher,
  type RunnerEventSender,
} from '@ironmussa/funny-runtime/services/runner-event-publisher';

import { SqlEventReceiptStore } from '../../services/grpc/event-receipts.js';
import { createEventsHandler } from '../../services/grpc/events-handler.js';

let folder: string;
let connection: DatabaseConnection;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'funny-lost-receipt-'));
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

afterEach(() => {
  connection.close();
  rmSync(folder, { recursive: true, force: true });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A runner process on the database at `path`, connected to a server with `applied` as its effects. */
function connect(path: string, applied: string[], relayed: string[]) {
  const store = new GrpcEventReplayStore(path);
  const handler = createEventsHandler({ isActive: () => true } as any, {
    authorizeThread: async () => true,
    sandboxOf: async () => null,
    receipts: new SqlEventReceiptStore({
      database: connection.db,
      transaction: async (work) => work(),
    }),
    applyEvent: async (_context, event) => {
      applied.push(`${event.sequence} ${event.eventType}`);
    },
    publishEvent: (_context, event) => {
      relayed.push(`${event.sequence} ${event.eventType}`);
    },
  });
  const sender: RunnerEventSender = {
    send: (_stream, message) => {
      call.emit('data', { session: { sessionEpoch: '1' }, ...message });
      return true;
    },
  };
  const publisher = new RunnerEventPublisher(sender, store);
  const call = Object.assign(new EventEmitter(), {
    pause: () => undefined,
    resume: () => undefined,
    write: (message: any) => {
      publisher.receiveReceipt(message);
      return true;
    },
  });
  handler(
    call as any,
    {
      correlationId: 'c',
      method: 'events',
      principal: { runnerId: 'r1', userId: 'u1', tenantId: null },
    } as any,
  );
  return { store, publisher };
}

/** What the disk holds of the database at `from`, as a power cut would leave it. */
function copyDisk(from: string, to: string): void {
  for (const suffix of ['', '-wal']) {
    if (existsSync(from + suffix)) copyFileSync(from + suffix, to + suffix);
  }
}

test('events whose receipt was lost are sent again and applied once', async () => {
  const applied: string[] = [];
  const relayed: string[] = [];
  const path = join(folder, 'runner.db');
  const afterPowerCut = join(folder, 'restored.db');

  const before = connect(path, applied, relayed);
  before.publisher.publish({ type: 'agent:status', threadId: 't1', data: { status: 'running' } });
  before.publisher.publish({ type: 'agent:result', threadId: 't1', data: { status: 'completed' } });
  // Both events are on the disk; the server's answers come after this.
  copyDisk(path, afterPowerCut);
  await settle();
  const once = ['1 agent:status', '2 agent:result'];
  expect(applied).toEqual(once);
  expect(before.store.pendingScopes()).toEqual([]);
  before.store.close();

  const restarted = connect(afterPowerCut, applied, relayed);
  expect(restarted.store.pendingScopes()).toHaveLength(1);
  restarted.publisher.activated();
  await settle();

  expect(applied).toEqual(once);
  expect(relayed).toEqual(once);
  // The server's answer settles them again, so they are not sent forever.
  expect(restarted.store.pendingScopes()).toEqual([]);
  restarted.store.close();
});

test('events lost after the server accepted them do not stop the thread', async () => {
  const applied: string[] = [];
  const relayed: string[] = [];
  const path = join(folder, 'runner.db');
  const afterPowerCut = join(folder, 'restored.db');
  const status = { type: 'agent:status', threadId: 't1', data: { status: 'running' } } as const;

  const before = connect(path, applied, relayed);
  before.publisher.publish(status);
  // The disk holds the first event only; the server gets both.
  copyDisk(path, afterPowerCut);
  before.publisher.publish(status);
  await settle();
  before.store.close();

  const restarted = connect(afterPowerCut, applied, relayed);
  restarted.publisher.activated();
  await settle();
  expect(applied).toEqual(['1 agent:status', '2 agent:status']);
  expect(restarted.store.pendingScopes()).toEqual([]);

  // The new process starts its own execution: nothing is refused as already seen.
  applied.length = 0;
  restarted.publisher.publish(status);
  restarted.publisher.publish({
    type: 'agent:result',
    threadId: 't1',
    data: { status: 'completed' },
  });
  await settle();
  expect(applied).toEqual(['1 agent:status', '2 agent:result']);
  expect(restarted.store.pendingScopes()).toEqual([]);
  restarted.store.close();
});
