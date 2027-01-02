/**
 * The `mcpConnections` tRPC procedures (openspec mcp-sign-in-for-every-agent):
 * a member sees and ends their own sign-ins only, and no answer has a token.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';
process.env.FUNNY_ENCRYPTION_KEYS = JSON.stringify({ active: 'k1', keys: { k1: 'ab'.repeat(32) } });

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedProjectMember } from '../helpers/test-db.js';

/** An end that has not come yet, whatever day the test runs. */
const FUTURE = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

describe('MCP sign-ins over tRPC', () => {
  let t: TestApp;
  const headers = (userId: string) => ({
    'X-Test-User-Id': userId,
    'Content-Type': 'application/json',
  });
  const list = async (userId: string, projectId = 'p1') => {
    const input = encodeURIComponent(JSON.stringify({ projectId }));
    const res = await t.app.request(`/api/trpc/mcpConnections.list?input=${input}`, {
      headers: headers(userId),
    });
    const text = await res.text();
    return { status: res.status, text, data: JSON.parse(text).result?.data };
  };
  const signOut = async (userId: string, id: string, projectId = 'p1') =>
    (
      await t.app.request('/api/trpc/mcpConnections.signOut', {
        method: 'POST',
        headers: headers(userId),
        body: JSON.stringify({ projectId, id }),
      })
    ).status;
  const signIn = async (
    userId: string,
    serverName: string,
    refreshToken: string | null,
    expiresAt = FUTURE,
  ) => {
    const { mcpConnectionsService } = await import('../../services/mcp-connections/service.js');
    const saved = await mcpConnectionsService.signedIn(
      { runnerId: 'r', runnerOwnerId: userId },
      {
        projectId: 'p1',
        serverName,
        serverUrl: 'https://mcp.test/mcp',
        resource: 'https://mcp.test/mcp',
        tokenEndpoint: 'https://mcp.test/token',
        clientId: 'client',
        clientSecret: 'a-secret',
        scope: null,
        accessToken: 'a-secret-access',
        refreshToken,
        expiresAt,
      },
    );
    return saved._unsafeUnwrap();
  };

  beforeAll(async () => {
    t = await createTestApp({ userId: 'alice' });
  });
  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM mcp_connections`);
    seedProject(t.db, { id: 'p1', userId: 'alice', path: '/repo-a' });
    seedProjectMember(t.db, { projectId: 'p1', userId: 'carol', role: 'member' });
  });

  test('lists the caller’s own, with an end only for one that cannot be renewed', async () => {
    await signIn('alice', 'linear', 'a-secret-refresh');
    await signIn('alice', 'notion', null);
    await signIn('carol', 'sentry', null);
    const { data, text } = await list('alice');
    const common = { id: expect.any(String), serverUrl: 'https://mcp.test/mcp', state: 'active' };
    expect(data).toEqual([
      { ...common, serverName: 'linear' },
      { ...common, serverName: 'notion', endsAt: FUTURE },
    ]);
    expect(text).not.toContain('secret');
    expect((await list('mallory')).status).toBe(404);
  });

  test('one past its end shows as ended, unless it can be renewed', async () => {
    const past = '2020-01-01T00:00:00.000Z';
    await signIn('alice', 'linear', 'a-secret-refresh', past);
    await signIn('alice', 'notion', null, past);
    const { data } = await list('alice');
    expect(data.map((c: { state: string }) => c.state)).toEqual(['active', 'ended']);
    expect(data[1].endsAt).toBeUndefined();
  });

  test('signs the caller out of their own only', async () => {
    const id = await signIn('alice', 'linear', null);
    expect(await signOut('carol', id)).toBe(404);
    expect(await signOut('mallory', id)).toBe(404);
    expect(await signOut('alice', id)).toBe(200);
    expect((await list('alice')).data).toEqual([]);
    expect(await signOut('alice', id)).toBe(404);
  });
});
