/**
 * The `threadMessages` procedures (openspec thread-to-thread-messages): only
 * the receiving thread's owner reaches them; a steer sharee gets 404 on each.
 */
import { describe, expect, test } from 'bun:test';

import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { ok } from 'neverthrow';

import type { ThreadAccessLevel } from '../ports.js';
import { threadMessagesRouter } from '../routers/thread-messages.js';
import { router } from '../trpc.js';
import { buildThread, portsWith, readTrpcBody } from './test-helpers.js';

const testRouter = router({ threadMessages: threadMessagesRouter });

const held: ThreadMessage = {
  id: 'm1',
  fromThreadId: 'a',
  fromTitle: 'Sender',
  toThreadId: 't1',
  content: 'fix it',
  state: 'held',
  failure: null,
  createdAt: 'now',
};

function setup() {
  const calls: string[] = [];
  const ports = portsWith({
    // `owner` is granted to the owner only; the sharee can view or steer, never own.
    threadAccess: {
      authorize: async (level: ThreadAccessLevel, threadId: string, userId: string) =>
        threadId === 't1' && (userId === 'owner' || (userId === 'sharee' && level !== 'owner'))
          ? buildThread({ id: 't1', userId: 'owner' })
          : null,
    },
    threadMessages: {
      listHeldThreads: async (userId) => (calls.push(`held-threads ${userId}`), ok(['t1'])),
      listHeld: async (userId, threadId) => (calls.push(`list ${userId} ${threadId}`), ok([held])),
      send: async (userId, threadId, messageId) => (
        calls.push(`send ${userId} ${threadId} ${messageId}`),
        ok({ ...held, state: 'delivered' })
      ),
      discard: async (userId, threadId, messageId) => (
        calls.push(`discard ${userId} ${threadId} ${messageId}`),
        ok({ ...held, state: 'discarded' })
      ),
      setDirect: async (userId, threadId, direct) => (
        calls.push(`direct ${userId} ${threadId} ${direct}`),
        ok({ direct })
      ),
    },
  });
  const call = async (userId: string, path: string, input: unknown, method = 'POST') => {
    const qs =
      method === 'GET' && input !== undefined
        ? `?input=${encodeURIComponent(JSON.stringify(input))}`
        : '';
    const res = await fetchRequestHandler({
      endpoint: '/trpc',
      router: testRouter,
      req: new Request(`http://x/trpc/threadMessages.${path}${qs}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify(input) : undefined,
      }),
      createContext: () => ({ userId, userRole: 'user', organizationId: null, ports }),
    });
    return { status: res.status, body: await readTrpcBody(res) };
  };
  return { call, calls };
}

const PROCEDURES: Array<[string, unknown, string]> = [
  ['listHeld', { id: 't1' }, 'GET'],
  ['send', { id: 't1', messageId: 'm1' }, 'POST'],
  ['discard', { id: 't1', messageId: 'm1' }, 'POST'],
  ['setDirect', { id: 't1', direct: true }, 'POST'],
];

describe('threadMessages router', () => {
  test('the owner lists, sends, discards and switches direct messages', async () => {
    const { call, calls } = setup();
    for (const [path, input, method] of PROCEDURES) {
      expect((await call('owner', path, input, method)).status).toBe(200);
    }
    expect(calls).toEqual([
      'list owner t1',
      'send owner t1 m1',
      'discard owner t1 m1',
      'direct owner t1 true',
    ]);
  });

  test('a steer sharee gets 404 on every procedure, and no port is reached', async () => {
    const { call, calls } = setup();
    for (const [path, input, method] of PROCEDURES) {
      const res = await call('sharee', path, input, method);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    expect(calls).toEqual([]);
  });

  test("lists the caller's own threads with held messages", async () => {
    const { call, calls } = setup();
    const res = await call('sharee', 'listHeldThreads', undefined, 'GET');
    expect(res.status).toBe(200);
    expect(calls).toEqual(['held-threads sharee']);
  });
});
