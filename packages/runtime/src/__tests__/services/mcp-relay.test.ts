/**
 * The relay to MCP servers a member signed in to (openspec
 * mcp-sign-in-for-every-agent, D2 and D5), against an MCP server and an
 * authorization server on loopback. The funny server's side is a small
 * stand-in with the same answers; its own rules are tested in
 * `packages/server/src/__tests__/services/mcp-connections.test.ts`.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import { createHash } from 'node:crypto';

import type { McpTokenValue } from '@funny/shared/runner-data-operations';

import { log } from '../../lib/logger.js';
import {
  grantAgentHttpRoute,
  mountAgentHttpRoute,
  stopAgentMcpHttp,
} from '../../services/agent-mcp-http.js';
import { createMcpAccess } from '../../services/mcp-relay/access.js';
import {
  createMcpConnectionsClient,
  McpConnectionRefused,
} from '../../services/mcp-relay/connections-client.js';
import { createMcpRelay, relayedMcpServer } from '../../services/mcp-relay/relay.js';
import { requestTokens } from '../../services/mcp-relay/token-endpoint.js';
import { startMcpSignInFixture, type McpSignInFixture } from '../helpers/mcp-sign-in-fixture.js';

type TokenRequest = Parameters<ReturnType<typeof createMcpConnectionsClient>['token']>[0];
type Settlement = Parameters<ReturnType<typeof createMcpConnectionsClient>['settle']>[0];

let fixture: McpSignInFixture;
let row: {
  threadId: string;
  token: string;
  refreshToken: string;
  due: boolean;
  lease: string | null;
  ended: boolean;
};
let settled: Settlement[];
let settleFailures: number;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** What the funny server answers, with one renewal at a time. */
const connections = {
  token: async (request: TokenRequest): Promise<McpTokenValue> => {
    if (request.threadId !== row.threadId) throw new McpConnectionRefused('not of this thread');
    if (row.ended) return { status: 'ended' };
    const refused = request.refusedTokenHash === hash(row.token);
    if (refused && request.renewed) {
      row.ended = true;
      return { status: 'ended' };
    }
    const serverUrl = fixture.mcpUrl;
    if (!refused && !row.due) return { status: 'token', serverUrl, token: row.token };
    if (row.lease) return { status: 'wait' };
    row.lease = crypto.randomUUID();
    return {
      status: 'renew',
      serverUrl,
      renewal: {
        leaseId: row.lease,
        refreshToken: row.refreshToken,
        tokenEndpoint: fixture.tokenEndpoint,
        clientId: 'client-1',
        resource: fixture.mcpUrl,
      },
    };
  },
  settle: async (result: Settlement): Promise<boolean> => {
    if (settleFailures > 0) {
      settleFailures -= 1;
      throw new Error('offline');
    }
    settled.push(result);
    if (result.leaseId !== row.lease) return false;
    row.lease = null;
    if (result.outcome === 'refused') row.ended = true;
    if (result.outcome === 'renewed') {
      Object.assign(row, {
        token: result.accessToken,
        refreshToken: result.refreshToken,
        due: false,
      });
    }
    return true;
  },
};

const entry = (threadId = 't1', path = '/mcp-remote/mc1') =>
  grantAgentHttpRoute(path, { threadId, userId: 'u1' });

function call(
  headers: Record<string, string> = {},
  options: { threadId?: string; method?: string; body?: string; path?: string } = {},
) {
  const { url, headers: auth } = entry(options.threadId, options.path);
  const method = options.method ?? 'POST';
  const body = { jsonrpc: '2.0', id: 7, method: 'tools/list' };
  return fetch(url, {
    method,
    redirect: 'manual',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...auth,
      ...headers,
    },
    ...(method === 'POST' && { body: options.body ?? JSON.stringify(body) }),
  });
}

beforeAll(() => {
  fixture = startMcpSignInFixture();
});
afterAll(() => {
  fixture.stop();
  stopAgentMcpHttp();
});

beforeEach(() => {
  Object.assign(fixture.state, {
    accepted: 'access-0',
    refreshToken: 'refresh-0',
    issued: 0,
    refreshes: [],
    seen: [],
    tokenEndpoint: 'works',
    redirectTo: null,
    acceptsRenewed: true,
  });
  row = {
    threadId: 't1',
    token: 'access-0',
    refreshToken: 'refresh-0',
    due: false,
    lease: null,
    ended: false,
  };
  settled = [];
  settleFailures = 0;
  mountAgentHttpRoute(
    '/mcp-remote/',
    createMcpRelay({
      access: createMcpAccess({ connections, fetch, wait: () => Bun.sleep(5) }),
      fetch,
    }),
  );
});

describe('what goes through', () => {
  test('the MCP headers and the body go out, with the access token and nothing else', async () => {
    const response = await call({
      'Mcp-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/list',
      'Mcp-Name': 'x',
      'Last-Event-ID': '4',
      Cookie: 'secret=1',
      'X-Agent': 'claude',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: 7, result: { method: 'tools/list' } });
    const [{ headers }] = fixture.state.seen;
    expect(headers).toMatchObject({
      authorization: 'Bearer access-0',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/list',
      'mcp-name': 'x',
      'last-event-id': '4',
    });
    expect(headers.cookie).toBeUndefined();
    expect(headers['x-agent']).toBeUndefined();
  });

  test('the other headers configured for the server go out too, and the agent never sees them', async () => {
    const relay = createMcpRelay({
      access: createMcpAccess({ connections, fetch, wait: () => Bun.sleep(5) }),
      fetch,
    });
    const configured = {
      'X-Team': 'a',
      authorization: 'Bearer old',
      Host: 'evil.test',
      'X-Key': '${TEAM_KEY}',
    };
    const granted = relayedMcpServer('mc1', { threadId: 't1', userId: 'u1' }, configured);
    mountAgentHttpRoute('/mcp-remote/', relay);
    expect(Object.keys(granted.headers ?? {})).toEqual(['Authorization']);
    await fetch(granted.url, {
      method: 'POST',
      headers: { ...granted.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
    });
    const [{ headers }] = fixture.state.seen;
    expect(headers).toMatchObject({ 'x-team': 'a', authorization: 'Bearer access-0' });
    expect(headers.host).not.toBe('evil.test');
    expect(headers['x-key']).toBeUndefined();
  });

  test('of the answer, its type and the MCP headers come back', async () => {
    const { headers } = await call();
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('mcp-session-id')).toBe('s-1');
    expect(headers.get('set-cookie')).toBeNull();
    expect(headers.get('x-internal')).toBeNull();
  });

  test('an event stream comes as it is sent', async () => {
    const rest = Promise.withResolvers<void>();
    fixture.state.restOfStream = rest.promise;
    const response = await call({ Accept: 'application/json, text/event-stream' });
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toBe('data: first\n\n');
    rest.resolve();
    const second = new TextDecoder().decode((await reader.read()).value);
    expect(second).toContain('"id":7');
  });

  test('a GET, its 405, and a DELETE pass as they are', async () => {
    expect((await call({}, { method: 'GET' })).status).toBe(405);
    expect((await call({}, { method: 'DELETE' })).status).toBe(204);
  });

  test("the server's own error passes as it is", async () => {
    const response = await call({ 'Mcp-Protocol-Version': '2026-07-28' });
    expect(response.status).toBe(400);
    expect(await response.text()).toBe('Mcp-Method is required');
  });
});

describe('what does not', () => {
  test('a redirect is not followed', async () => {
    fixture.state.redirectTo = `${fixture.base}/elsewhere`;
    const answer = await (await call()).json();
    expect(answer).toMatchObject({ id: 7, error: { message: expect.stringContaining('reach') } });
    expect(fixture.state.seen).toHaveLength(1);
  });

  test('a thread the sign-in is not for is refused, and nothing is sent', async () => {
    const response = await call({}, { threadId: 'other' });
    expect(response.status).toBe(403);
    expect(fixture.state.seen).toEqual([]);
  });

  test('without the thread token it is 403, never a 401 that starts a sign-in', async () => {
    const response = await call({ Authorization: 'Bearer wrong' });
    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toBeNull();
    expect(fixture.state.seen).toEqual([]);
  });

  test.each([
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp-remote/mc1',
    '/.well-known/oauth-authorization-server',
    '/mcp-remote/mc1/.well-known/openid-configuration',
  ])('%s is not found', async (path) => {
    expect((await call({}, { method: 'GET', path })).status).toBe(404);
  });
});

describe('renewing', () => {
  test('four agents after the expiry: one use of the refresh token, four answers', async () => {
    row.due = true;
    fixture.state.accepted = null;
    const answers = await Promise.all([call(), call(), call(), call()]);
    for (const answer of answers) expect(await answer.json()).toMatchObject({ id: 7, result: {} });
    expect(fixture.state.refreshes).toEqual(['refresh-0']);
    expect(row).toMatchObject({ token: 'access-1', refreshToken: 'refresh-1' });
  });

  test('a refused token is renewed and the request repeated, for four at once too', async () => {
    fixture.state.accepted = 'something else';
    const answers = await Promise.all([call(), call(), call(), call()]);
    for (const answer of answers) expect(await answer.json()).toMatchObject({ id: 7, result: {} });
    expect(fixture.state.refreshes).toEqual(['refresh-0']);
    const bodies = new Set(fixture.state.seen.map(({ body }) => body));
    expect(bodies.size).toBe(1);
  });

  test('a renewed token the server refuses too ends the sign-in, with one renewal', async () => {
    fixture.state.accepted = null;
    fixture.state.acceptsRenewed = false;
    const answer = await (await call()).json();
    expect(answer.error.message).toContain('sign in again in funny');
    expect(row.ended).toBe(true);
    expect(fixture.state.refreshes).toEqual(['refresh-0']);
  });

  test('a refused renewal ends it, and the next request sends nothing', async () => {
    row.due = true;
    fixture.state.tokenEndpoint = 'refuses';
    expect((await (await call()).json()).error.message).toContain('sign in again');
    expect(settled).toMatchObject([{ outcome: 'refused' }]);
    expect((await (await call()).json()).error.message).toContain('sign in again');
    expect(fixture.state.seen).toEqual([]);
  });

  test('an outage of the authorization server is not a refusal', async () => {
    row.due = true;
    fixture.state.tokenEndpoint = 'down';
    expect((await (await call()).json()).error.message).toContain('Try again later');
    expect(settled).toMatchObject([{ outcome: 'unreachable' }]);
    expect(row.ended).toBe(false);
  });

  test('new tokens are sent until the server has them', async () => {
    row.due = true;
    settleFailures = 2;
    expect((await call()).status).toBe(200);
    expect(settled).toMatchObject([{ outcome: 'renewed', refreshToken: 'refresh-1' }]);
  });

  test('a notification has no answer to carry the failure: it gets a status', async () => {
    row.ended = true;
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect((await call({}, { body })).status).toBe(403);
  });
});

describe('where a token may go', () => {
  const neverFetch = async (): Promise<Response> => {
    throw new Error('sent');
  };

  test('not to a server without https', async () => {
    const access = async () =>
      ({
        status: 'token',
        serverUrl: 'http://mcp.example.com/mcp',
        token: 'x',
        renewed: false,
      }) as const;
    const sent = spyOn({ neverFetch }, 'neverFetch');
    mountAgentHttpRoute('/mcp-remote/', createMcpRelay({ access, fetch: sent }));
    expect((await (await call()).json()).error.message).toContain('reach');
    expect(sent).not.toHaveBeenCalled();
  });

  test('not to a token endpoint without https', async () => {
    const answer = await requestTokens('http://auth.example.com/token', {}, neverFetch);
    expect(answer._unsafeUnwrapErr()).toMatchObject({ kind: 'refused' });
  });

  test('a lifetime no date can hold counts as none stated', async () => {
    const answer = await requestTokens('https://auth.example.com/token', {}, async () =>
      Response.json({ access_token: 'a', expires_in: 1e20 }),
    );
    expect(answer._unsafeUnwrap()).toEqual({ accessToken: 'a' });
  });
});

describe('logs', () => {
  const spies = (['info', 'warn', 'error'] as const).map((level) => spyOn(log, level));
  afterEach(() => spies.forEach((spy) => spy.mockClear()));

  test('no token is logged, when a renewal works or fails', async () => {
    row.due = true;
    settleFailures = 9;
    await call();
    row = { ...row, due: true, lease: null };
    fixture.state.tokenEndpoint = 'refuses';
    await call();
    const written = JSON.stringify(spies.map((spy) => spy.mock.calls));
    expect(written).toContain('mcp-relay');
    expect(written).not.toMatch(/access-\d|refresh-\d/);
  });
});

describe('the data channel', () => {
  test('a refusal and an answer of another shape are errors', async () => {
    const answers: unknown[] = [{ error: 'refused', message: 'no' }, { connections: 'x' }, null];
    const client = createMcpConnectionsClient(async () => answers.shift());
    await expect(client.list('t1')).rejects.toBeInstanceOf(McpConnectionRefused);
    await expect(client.list('t1')).rejects.toThrow();
    await expect(client.list('t1')).rejects.toThrow();
  });
});
