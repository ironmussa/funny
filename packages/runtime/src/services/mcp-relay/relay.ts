/**
 * @domain subdomain: Agent Tooling
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The relay (openspec mcp-sign-in-for-every-agent, D2): an agent reaches an MCP
 * server its thread's owner signed in to at `/mcp-remote/<connectionId>` on the
 * runner's loopback listener, with the thread's own token. The relay adds the
 * access token, so no agent, file or log ever holds it. It sends the request
 * only to the address the owner signed in to, and follows no redirect.
 */

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { mayCarryCredentials } from '@funny/shared/lib/network-address';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { safeFetch } from '../../lib/ssrf-guard.js';
import { metric } from '../../lib/telemetry.js';
import {
  agentContextFor,
  grantAgentHttpRoute,
  mountAgentHttpRoute,
  upstreamHeadersFor,
  type HttpMcpServerEntry,
} from '../agent-mcp-http.js';
import { createMcpAccess, type GetMcpAccess, type McpAccess } from './access.js';
import { mcpConnectionsClient, McpConnectionRefused } from './connections-client.js';
import type { OutboundFetch } from './token-endpoint.js';

const ROUTE_PREFIX = '/mcp-remote/';
const FORWARDED_METHODS = new Set(['POST', 'GET', 'DELETE']);
/** Of the agent's request, and of the answer. Everything else stays here. */
const REQUEST_HEADERS = new Set(['accept', 'content-type', 'last-event-id']);
const RESPONSE_HEADERS = new Set(['content-type']);
/** JSON-RPC's first code for a server's own errors. */
const RELAY_ERROR_CODE = -32000;

type Outcome = 'ok' | 'upstream_error' | 'refused' | 'ended' | 'unreachable';

const MESSAGES = {
  ended:
    'The sign-in to this MCP server is over. Ask the user to sign in again in funny (project settings, MCP servers).',
  unreachable: 'funny could not reach this MCP server or its sign-in service. Try again later.',
  refused: 'This thread cannot use this MCP sign-in.',
} satisfies Record<Exclude<Outcome, 'ok' | 'upstream_error'>, string>;

/** Protocol versions add `Mcp-*` headers and servers require them, so all pass. */
function mcpHeaders(from: Headers, allowed: ReadonlySet<string>): Headers {
  const headers = new Headers();
  for (const [name, value] of from) {
    if (allowed.has(name) || name.startsWith('mcp-')) headers.set(name, value);
  }
  return headers;
}

const rpcRequest = z.object({ id: z.union([z.string(), z.number()]), method: z.string() });

/** The id of the JSON-RPC request in `body`; null for a notification or anything else. */
function requestId(body: ArrayBuffer | undefined): string | number | null {
  if (!body) return null;
  const parsed = parseStoredJson(rpcRequest, new TextDecoder().decode(body), 'MCP request');
  return parsed.ok ? parsed.value.id : null;
}

/**
 * A failure the agent can read: the answer to its JSON-RPC request when there
 * is one. Never 401, which makes an agent start a sign-in of its own.
 */
function failure(outcome: keyof typeof MESSAGES, body: ArrayBuffer | undefined): Response {
  const message = MESSAGES[outcome];
  const id = outcome === 'refused' ? null : requestId(body);
  if (id === null) {
    return new Response(message, { status: outcome === 'unreachable' ? 502 : 403 });
  }
  return Response.json({ jsonrpc: '2.0', id, error: { code: RELAY_ERROR_CODE, message } });
}

export interface McpRelayDeps {
  access: GetMcpAccess;
  fetch: OutboundFetch;
}

export function createMcpRelay(deps: McpRelayDeps) {
  /** One request to the MCP server with `token`; null when it could not be made. */
  async function send(
    req: Request,
    body: ArrayBuffer | undefined,
    { serverUrl, token }: Extract<McpAccess, { status: 'token' }>,
  ): Promise<Response | null> {
    if (!mayCarryCredentials(serverUrl)) return null;
    const headers = new Headers(upstreamHeadersFor(req));
    for (const [name, value] of mcpHeaders(req.headers, REQUEST_HEADERS)) headers.set(name, value);
    headers.set('authorization', `Bearer ${token}`);
    try {
      const init: BunFetchRequestInit = {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
        // The agent decides how long it waits: a tool call or an event stream may be silent.
        signal: req.signal,
        timeout: false,
      };
      const response = await deps.fetch(serverUrl, init);
      const redirected = response.status >= 300 && response.status < 400;
      if (!redirected) return response;
      await response.body?.cancel();
      log.warn('An MCP server answered with a redirect, which is not followed', {
        namespace: 'mcp-relay',
        status: response.status,
      });
    } catch (error) {
      if (!req.signal.aborted) {
        log.warn('An MCP server could not be reached', {
          namespace: 'mcp-relay',
          error: errorMessage(error),
        });
      }
    }
    return null;
  }

  async function relay(
    req: Request,
    threadId: string,
    connectionId: string,
  ): Promise<{ outcome: Outcome; response: Response }> {
    const body = req.method === 'POST' ? await req.arrayBuffer() : undefined;
    const fail = (outcome: keyof typeof MESSAGES) => ({
      outcome,
      response: failure(outcome, body),
    });
    try {
      let refused: { token: string; renewed: boolean } | undefined;
      // The stored token, then a renewed one. A second refusal is reported to
      // the server, which ends the sign-in.
      for (;;) {
        const access = await deps.access({ threadId, connectionId, refused });
        if (access.status !== 'token') return fail(access.status);
        const answer = await send(req, body, access);
        if (!answer) return fail('unreachable');
        if (answer.status !== 401) {
          return {
            outcome: answer.ok ? 'ok' : 'upstream_error',
            response: new Response(answer.body, {
              status: answer.status,
              headers: mcpHeaders(answer.headers, RESPONSE_HEADERS),
            }),
          };
        }
        await answer.body?.cancel();
        refused = { token: access.token, renewed: access.renewed };
      }
    } catch (error) {
      if (error instanceof McpConnectionRefused) return fail('refused');
      log.warn('Could not ask the server for an MCP sign-in', {
        namespace: 'mcp-relay',
        threadId,
        error: errorMessage(error),
      });
      return fail('unreachable');
    }
  }

  return async function handle(req: Request, url: URL): Promise<Response> {
    const connectionId = /^\/mcp-remote\/([\w-]+)$/.exec(url.pathname)?.[1];
    // Also the sign-in metadata an agent looks for below the address.
    if (!connectionId) return new Response('Not found', { status: 404 });
    const ctx = agentContextFor(req);
    // Not 401: an agent would start a sign-in of its own.
    if (!ctx) return new Response('Forbidden', { status: 403 });
    if (!FORWARDED_METHODS.has(req.method)) {
      return new Response('Method not allowed', { status: 405 });
    }
    const { outcome, response } = await relay(req, ctx.threadId, connectionId);
    metric('mcp_relay.requests', 1, { unit: '1', type: 'sum', attributes: { outcome } });
    return response;
  };
}

/** Production: the server's sign-ins, and addresses checked by the SSRF guard. */
const relay = createMcpRelay({
  access: createMcpAccess({ connections: mcpConnectionsClient, fetch: safeFetch }),
  fetch: safeFetch,
});

/** Headers of a configured server that are not its own to set on a relayed request. */
const NOT_CONFIGURABLE = new Set([
  'authorization',
  'connection',
  'content-length',
  'host',
  'transfer-encoding',
]);

/**
 * The other headers the member configured for the server (a tenant, a team).
 * One that names a variable is left out: only the agent's CLI expands those.
 */
function configuredHeaders(headers: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => !NOT_CONFIGURABLE.has(name.toLowerCase()) && !value.includes('${'),
    ),
  );
}

/** The entry an agent's start gets for a sign-in: the relay's address and the thread's token. */
export function relayedMcpServer(
  connectionId: string,
  ctx: { threadId: string; userId: string },
  headers?: Record<string, string>,
): HttpMcpServerEntry {
  mountAgentHttpRoute(ROUTE_PREFIX, relay);
  return grantAgentHttpRoute(`${ROUTE_PREFIX}${connectionId}`, ctx, configuredHeaders(headers));
}
