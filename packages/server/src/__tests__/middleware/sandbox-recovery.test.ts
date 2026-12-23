import { describe, expect, test } from 'bun:test';

import { Hono } from 'hono';
import { ok } from 'neverthrow';

import type { ServerEnv } from '../../lib/types.js';
import { createSandboxRecovery } from '../../middleware/sandbox-recovery.js';
import { buildThread } from '../helpers/thread-fixture.js';

function setup(opts: {
  userId?: string;
  runtime?: 'local' | 'sandbox';
  /** Answers of `isLost`, in order. */
  lost: boolean[];
  runnerStatus?: 200 | 409 | 502;
  /** The proxy found the sandbox asleep with no machine free. */
  waits?: boolean;
}) {
  const left: unknown[] = [];
  const recovered: unknown[] = [];
  let forwarded = 0;
  const app = new Hono<ServerEnv>();
  app.post(
    '/api/threads/:id/message',
    async (c, next) => {
      c.set('userId', opts.userId ?? 'owner');
      const runtime = opts.runtime ?? 'sandbox';
      c.set('thread', buildThread({ id: 't1', userId: 'owner', runtime }));
      await next();
    },
    createSandboxRecovery({
      isLost: async () => opts.lost.shift() ?? false,
      launcherFor: () => ({
        leaveMessage: async (userId, threadId, payload) => {
          left.push([userId, threadId, payload]);
          return ok(undefined);
        },
        recover: async (userId, threadId, payload) => {
          recovered.push([userId, threadId, payload]);
          return ok({ thread: undefined, started: Promise.resolve() });
        },
      }),
    }),
    async (c) => {
      forwarded++;
      if (opts.waits) c.set('sandboxWaits', true);
      await c.req.text();
      return c.json({ from: 'runner' }, opts.runnerStatus ?? 200);
    },
  );
  const send = () =>
    app.request('/api/threads/t1/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'go on' }),
    });
  return { send, recovered, left, forwarded: () => forwarded };
}

describe('recoverLostSandbox', () => {
  test("the owner's message opens a new sandbox instead of going to the lost one", async () => {
    const { send, recovered, forwarded } = setup({ lost: [true] });
    const res = await send();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(recovered).toEqual([['owner', 't1', { content: 'go on' }]]);
    expect(forwarded()).toBe(0);
  });

  test('a sandbox found gone only when its runner does not answer is recovered too', async () => {
    const { send, recovered } = setup({ lost: [false, true], runnerStatus: 502 });
    const res = await send();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    expect(recovered).toHaveLength(1);
  });

  test("the owner's message stays with a sandbox that waits for a machine", async () => {
    const { send, left, recovered } = setup({ lost: [false], runnerStatus: 502, waits: true });
    const res = await send();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, waiting: true });
    expect(left).toEqual([['owner', 't1', { content: 'go on' }]]);
    expect(recovered).toHaveLength(0);
  });

  test("a sharee's message is not kept for later", async () => {
    const { send, left } = setup({
      userId: 'sharee',
      lost: [false],
      runnerStatus: 502,
      waits: true,
    });
    expect((await send()).status).toBe(502);
    expect(left).toHaveLength(0);
  });

  test("a live sandbox keeps the runner's answer, an error included", async () => {
    for (const runnerStatus of [200, 409, 502] as const) {
      const { send, recovered } = setup({ lost: [false, false], runnerStatus });
      const res = await send();
      expect(res.status).toBe(runnerStatus);
      expect(await res.json()).toEqual({ from: 'runner' });
      expect(recovered).toHaveLength(0);
    }
  });

  test('a steer sharee never opens a machine on the owner account', async () => {
    const { send, recovered, forwarded } = setup({ userId: 'sharee', lost: [true] });
    expect((await send()).status).toBe(409);
    expect(recovered).toHaveLength(0);
    expect(forwarded()).toBe(0);
  });

  test('a thread outside a sandbox is not looked at', async () => {
    const { send, recovered } = setup({ runtime: 'local', lost: [true] });
    expect((await send()).status).toBe(200);
    expect(recovered).toHaveLength(0);
  });
});
