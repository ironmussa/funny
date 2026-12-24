// POST /api/git/:threadId/follow: who may lease a checkout, and with what.

import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { Hono } from 'hono';
import { ok } from 'neverthrow';

const mocks = (() => ({
  openCheckout: vi.fn(() => ({ followed: true, files: true })),
  closeCheckout: vi.fn(),
}))();

const actualGitHelpers = await import('../../routes/git/helpers.js');
const actualThreadManager = await import('../../services/thread-manager.js');
mock.module('../../services/open-checkout-leases.js', () => mocks);
mock.module('../../routes/git/helpers.js', () => ({
  ...actualGitHelpers,
  requireProjectCwd: async () => ok('/repo'),
}));
mock.module('../../services/thread-manager.js', () => ({
  ...actualThreadManager,
  getThread: async (id: string) => ({ id, projectId: 'p1', userId: 'u1', worktreePath: '/wt' }),
}));

const { followRoutes } = await import('../../routes/git/follow.js');

function follow(body: unknown, identity: Record<string, string> = { userId: 'u1' }) {
  const app = new Hono<any>();
  app.use('*', async (c, next) => {
    for (const [key, value] of Object.entries(identity)) c.set(key, value);
    await next();
  });
  app.route('/git', followRoutes);
  return app.request('/git/t1/follow', { method: 'POST', body: JSON.stringify(body) });
}

describe('POST /git/:threadId/follow', () => {
  beforeEach(() => {
    mocks.openCheckout.mockClear();
    mocks.closeCheckout.mockClear();
  });

  test('the owner starts and ends a lease on the stored checkout', async () => {
    const res = await follow({ viewerId: 'v1', open: true, worktreePath: '/etc' });
    expect(await res.json()).toEqual({ followed: true, files: true });
    expect(mocks.openCheckout).toHaveBeenCalledWith(
      {
        projectId: 'p1',
        projectPath: '/repo',
        threadId: 't1',
        userId: 'u1',
        worktreePath: '/wt',
      },
      'v1',
    );
    await follow({ viewerId: 'v1', open: false });
    expect(mocks.closeCheckout).toHaveBeenCalledWith('t1', 'v1');
  });

  test('another user is refused, a steer sharee too', async () => {
    const body = { viewerId: 'v1', open: true };
    expect((await follow(body, { userId: 'u2' })).status).toBe(403);
    const sharee = { userId: 'u2', shareLevel: 'steer', onBehalfOfThread: 't1' };
    expect((await follow(body, sharee)).status).toBe(403);
    expect(mocks.openCheckout).not.toHaveBeenCalled();
  });

  test('a body without a viewer is refused', async () => {
    expect((await follow({ open: true })).status).toBe(400);
  });
});
