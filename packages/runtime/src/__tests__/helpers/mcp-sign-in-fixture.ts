/**
 * An MCP server and its authorization server on loopback, as the ones tried
 * for openspec mcp-sign-in-for-every-agent: access tokens that stop working,
 * refresh tokens that work once, answers as JSON or as an event stream, and
 * protocol 2026-07-28 with its required `Mcp-Method` header.
 */

interface SeenRequest {
  method: string;
  headers: Record<string, string>;
  body: string;
}

export function startMcpSignInFixture() {
  const state = {
    /** The one access token the MCP server accepts; null: none is good enough. */
    accepted: null as string | null,
    refreshToken: 'refresh-0',
    issued: 0,
    /** Every use of a refresh token, good or not. */
    refreshes: [] as string[],
    registrations: [] as Array<Record<string, unknown>>,
    seen: [] as SeenRequest[],
    /** What the token endpoint does instead of answering. */
    tokenEndpoint: 'works' as 'works' | 'down' | 'refuses',
    redirectTo: null as string | null,
    /** New tokens are not accepted by the MCP server either. */
    acceptsRenewed: true,
    /** The second event of an event stream waits for it. */
    restOfStream: Promise.resolve(),
  };

  const issue = () => {
    state.issued += 1;
    const accessToken = `access-${state.issued}`;
    if (state.acceptsRenewed) state.accepted = accessToken;
    state.refreshToken = `refresh-${state.issued}`;
    return Response.json({
      access_token: accessToken,
      token_type: 'Bearer',
      refresh_token: state.refreshToken,
      expires_in: 3600,
      scope: 'read',
    });
  };

  async function token(req: Request): Promise<Response> {
    const form = new URLSearchParams(await req.text());
    if (state.tokenEndpoint === 'down') return new Response('Bad gateway', { status: 502 });
    const refused = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    if (state.tokenEndpoint === 'refuses') return refused();
    if (form.get('grant_type') === 'authorization_code') {
      return form.get('code') === 'good-code' ? issue() : refused();
    }
    const used = form.get('refresh_token') ?? '';
    state.refreshes.push(used);
    return used === state.refreshToken ? issue() : refused();
  }

  async function mcp(req: Request): Promise<Response> {
    const body = await req.text();
    const headers = Object.fromEntries(req.headers);
    state.seen.push({ method: req.method, headers, body });
    if (state.redirectTo) return Response.redirect(state.redirectTo, 307);
    if (!state.accepted || headers.authorization !== `Bearer ${state.accepted}`) {
      const metadata = `${base}/.well-known/oauth-protected-resource`;
      return new Response('', {
        status: 401,
        headers: { 'WWW-Authenticate': `Bearer resource_metadata="${metadata}"` },
      });
    }
    if (req.method === 'GET') return new Response('', { status: 405 });
    if (req.method === 'DELETE') return new Response(null, { status: 204 });
    if (headers['mcp-protocol-version'] === '2026-07-28' && !headers['mcp-method']) {
      return new Response('Mcp-Method is required', { status: 400 });
    }
    const { id, method } = JSON.parse(body);
    const answer = JSON.stringify({ jsonrpc: '2.0', id, result: { method } });
    const answered = { 'Mcp-Session-Id': 's-1', 'Set-Cookie': 'a=b', 'X-Internal': 'x' };
    if (!headers.accept?.includes('text/event-stream')) {
      return new Response(answer, {
        headers: { ...answered, 'Content-Type': 'application/json' },
      });
    }
    // Two events, the second held by the test: a relay that collects the answer shows.
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const event = (data: string) =>
          controller.enqueue(new TextEncoder().encode(`data: ${data}\n\n`));
        event('first');
        await state.restOfStream;
        event(answer);
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { ...answered, 'Content-Type': 'text/event-stream' },
    });
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (req): Promise<Response> => {
      const { pathname } = new URL(req.url);
      if (pathname === '/mcp') return mcp(req);
      if (pathname === '/token') return token(req);
      if (pathname === '/register') {
        state.registrations.push(await req.json());
        return Response.json({ client_id: 'client-1', redirect_uris: [] });
      }
      if (pathname === '/.well-known/oauth-protected-resource') {
        return Response.json({ resource: `${base}/mcp`, authorization_servers: [base] });
      }
      if (pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
        });
      }
      return new Response('Not found', { status: 404 });
    },
  });
  const base: string = `http://127.0.0.1:${server.port}`;

  return {
    state,
    base,
    mcpUrl: `${base}/mcp`,
    tokenEndpoint: `${base}/token`,
    stop: () => server.stop(true),
  };
}

export type McpSignInFixture = ReturnType<typeof startMcpSignInFixture>;
