/**
 * @domain subdomain: Agent Tooling
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * funny's own MCP servers (`funny`, `funny_browser`) over streamable HTTP, so
 * every agent gets the same tools whatever its provider: Claude, Codex and ACP
 * providers all take an `{ type: 'http', url, headers }` entry, while an
 * in-process SDK server only works for Claude.
 *
 * The listener binds to loopback on an ephemeral port and is separate from
 * the runtime API, so it is never reachable through the server tunnel. Each
 * thread gets one random bearer token, bound to its user and paths, that
 * opens every server at `/mcp/<name>`. The token is stable across spawns of
 * the thread — the orchestrator compares MCP config to decide whether a
 * follow-up can reuse the running agent — and is revoked when the thread is
 * deleted. Requests are stateless: one MCP server per request.
 */

import { randomBytes } from 'crypto';

import type { OfferedThreadModel } from '@funny/shared/contracts/agent-thread-models';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';

import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';

const NS = 'agent-mcp-http';

/** What a tool may know about the spawn it serves — from the grant, never the model. */
export interface AgentToolContext {
  threadId: string;
  userId: string;
  cwd?: string;
  assetsDir?: string;
  /** `funny_browser`: a read-only thread's browser downloads and uploads nothing (agent-browser engine). */
  readOnly?: boolean;
  /** `funny_desktop`: false when the thread owner turned the panel's screen captures off. */
  desktopFrames?: boolean;
  /** `funny_desktop`: false when the thread owner turned the agent's cursor on their screen off. */
  desktopCursor?: boolean;
  /** `funny_desktop`: true when the thread owner allowed headed actions (their real mouse and keyboard). */
  desktopHeaded?: boolean;
  /** funny_desktop: false for a start without a shell; `desktop_launch` is not listed. */
  desktopLaunch?: boolean;
  /** False for a thread that may not schedule a deferred wake: `funny_watch` is not listed. */
  scheduledWakes?: boolean;
  /**
   * False for a thread the server refuses the factory tools to, or whose owner
   * has no factory in its project: they are not listed.
   */
  factoryTools?: boolean;
  /**
   * False for a thread the server refuses the issue tools to (scratch,
   * sandbox, read-only, factory threads): they are not listed.
   */
  issueTools?: boolean;
  /** False for a thread the server refuses the owner's settings to: `funny_settings_get` is not listed. */
  settingsTool?: boolean;
  /**
   * True for the thread implementing a factory run: `funny_factory_report_finding`
   * is listed. Absent (not listed) for any other thread.
   */
  findingReports?: boolean;
  /** False for a thread the server refuses the automation tools to: they are not listed. */
  automationTools?: boolean;
  /** False while the server does not serve secret requests: `funny_request_secret` is not listed. */
  secretRequests?: boolean;
  /** False for a thread the server refuses it to: `funny_delete_secret` is not listed. */
  secretDeletion?: boolean;
  /**
   * False for a thread whose tool policy runs nothing on its checkout (an
   * orchestrator): `funny_run_command`, `funny_stop_command`, `funny_run_checks`
   * and `funny_move_to_worktree` are not listed.
   */
  commandTools?: boolean;
  /** False for a thread that may not start others (`canSpawnThreads`): `funny_spawn_thread` is not listed. */
  spawnTool?: boolean;
  /** Where a thread it starts works when the call names no mode (`spawnedThreadMode`); absent: `local`. */
  spawnMode?: 'local' | 'worktree';
  /** The models its owner lets it choose for a thread it starts; absent: the default list. */
  spawnModels?: OfferedThreadModel[];
}

// A type alias, not an interface, so it is assignable to the MCP SDK's
// CallToolResult (an object type with an index signature).
export type AgentToolResult = {
  content: Array<
    { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
  >;
  isError?: boolean;
};

/** One tool, independent of the MCP server hosting it. */
/**
 * What a tool reads from the MCP SDK's per-call context: the call's abort
 * signal. Absent when a tool is called outside an MCP request (tests).
 */
export type AgentToolExtra = Pick<RequestHandlerExtra<ServerRequest, ServerNotification>, 'signal'>;

export interface AgentToolDefinition {
  name: string;
  description: string;
  /** A zod schema per argument of the tool (`{}` for none). */
  schema: Record<string, z.ZodType>;
  run: (args: any, extra: AgentToolExtra | undefined) => Promise<AgentToolResult>;
}

/** A funny MCP server: its tools are built per request for the token's thread. */
export interface AgentMcpServerSpec {
  name: string;
  /**
   * Sent to the agent at every start; Claude Code cuts them near 2,000
   * characters. Built per request, for the tools the thread is listed.
   */
  instructions: (ctx: AgentToolContext) => string;
  /** Claude: always list the tools instead of deferring them behind tool search. */
  alwaysLoad?: boolean;
  tools: (ctx: AgentToolContext) => AgentToolDefinition[];
}

/** token → spawn context; threadId → its token (one per thread). */
const grants = new Map<string, AgentToolContext>();
const tokenByThread = new Map<string, string>();
/** token → path → the headers a route adds to what it sends on; the agent never sees them. */
const upstreamHeaders = new Map<string, Map<string, Record<string, string>>>();
/** Servers ever granted, by name — what `/mcp/<name>` can serve. */
const servers = new Map<string, AgentMcpServerSpec>();

/**
 * Completed results of funny's own MCP tools, per thread and canonical tool name
 * (`mcp__<server>__<tool>`). Some ACP providers (notably `agy acp`) omit `rawOutput`
 * and `content` on `tool_call_update(status: "completed")` for MCP calls; the
 * message handler drains this queue to backfill the real result.
 */
const MAX_RECORDED_RESULTS_PER_TOOL = 16;
const recordedResults = new Map<string, Map<string, string[]>>();

function serializeAgentToolResult(result: AgentToolResult): string {
  if (!result.isError && result.content.every((b) => b.type === 'text')) {
    return result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
  }
  return JSON.stringify(result);
}

function recordAgentMcpResult(threadId: string, toolName: string, result: AgentToolResult): void {
  let byTool = recordedResults.get(threadId);
  if (!byTool) {
    byTool = new Map<string, string[]>();
    recordedResults.set(threadId, byTool);
  }
  let queue = byTool.get(toolName);
  if (!queue) {
    queue = [];
    byTool.set(toolName, queue);
  }
  if (queue.length >= MAX_RECORDED_RESULTS_PER_TOOL) queue.shift();
  queue.push(serializeAgentToolResult(result));
}

/**
 * Drain the oldest recorded result of a funny MCP tool for `threadId`, or null
 * when none was recorded. Called by `AgentMessageHandler` on every `mcp__*`
 * `tool_result` so providers that omit MCP outputs still show the real result
 * and providers that include them never leave stale entries behind.
 */
export function takeAgentMcpResult(threadId: string, toolName: string): string | null {
  const byTool = recordedResults.get(threadId);
  const queue = byTool?.get(toolName);
  if (!queue || queue.length === 0) return null;
  const value = queue.shift()!;
  if (queue.length === 0) byTool!.delete(toolName);
  if (byTool!.size === 0) recordedResults.delete(threadId);
  return value;
}

/**
 * A plain HTTP route on the same loopback listener, for an agent command that
 * is not an MCP tool (`funny-artifact`) or for an MCP server on another machine
 * (`mcp-relay/`). The route authenticates its own requests: the listener does not.
 */
export type AgentHttpRoute = (req: Request, url: URL) => Promise<Response>;
const routes = new Map<string, AgentHttpRoute>();

let listener: ReturnType<typeof Bun.serve> | null = null;

function bearerOf(req: Request): string | undefined {
  return /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
}

/** The thread a request's token was granted to; null without a valid one. */
export function agentContextFor(req: Request): AgentToolContext | null {
  const token = bearerOf(req);
  return (token && grants.get(token)) || null;
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  for (const [prefix, route] of routes) {
    if (url.pathname.startsWith(prefix)) return route(req, url);
  }
  const name = /^\/mcp\/([\w-]+)$/.exec(url.pathname)?.[1];
  const spec = name ? servers.get(name) : undefined;
  if (!spec) return new Response('Not found', { status: 404 });
  const ctx = agentContextFor(req);
  if (!ctx) {
    metric('agent_mcp_http.unauthorized', 1, {
      unit: '1',
      type: 'sum',
      attributes: { server: spec.name },
    });
    return new Response('Unauthorized', { status: 401 });
  }
  const server = new McpServer(
    { name: spec.name, version: '1.0.0' },
    { instructions: spec.instructions(ctx) },
  );
  for (const def of spec.tools(ctx)) {
    const canonicalName = `mcp__${spec.name}__${def.name}`;
    server.registerTool(
      def.name,
      { description: def.description, inputSchema: def.schema },
      async (args, extra) => {
        const result = await def.run(args ?? {}, extra);
        recordAgentMcpResult(ctx.threadId, canonicalName, result);
        return result;
      },
    );
  }
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    void server.close().catch(() => {});
  }
}

function ensureListener(): ReturnType<typeof Bun.serve> {
  listener ??= Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // Non-MCP paths only (MCP requests disable it below). Overridable for tests.
    idleTimeout: Number(process.env.FUNNY_AGENT_MCP_IDLE_TIMEOUT_S) || 120,
    fetch: (req, server) => {
      // A tool call is silent until its tool returns, and some run long (a
      // synchronous check ≤ 30 min), so no idle cutoff for MCP requests: each
      // tool bounds itself, and the agent closing the request aborts it.
      server.timeout(req, 0);
      return handle(req).catch((err) => {
        log.warn('agent MCP request failed', { namespace: NS, error: String(err) });
        return new Response('Internal error', { status: 500 });
      });
    },
  });
  return listener;
}

function tokenFor(ctx: AgentToolContext): string {
  let token = tokenByThread.get(ctx.threadId);
  if (!token || grants.get(token)?.userId !== ctx.userId) {
    revokeAgentMcpHttp(ctx.threadId);
    token = randomBytes(32).toString('base64url');
    tokenByThread.set(ctx.threadId, token);
  }
  // Both servers share the token: keep what either granted (paths may change).
  grants.set(token, { ...grants.get(token), ...ctx });
  return token;
}

/** An HTTP MCP server entry in the internal (Claude-shaped) format. */
export interface HttpMcpServerEntry {
  type: 'http';
  url: string;
  headers: Record<string, string>;
  alwaysLoad?: true;
}

/**
 * Grant a spawn access to one funny MCP server. Returns its entry in the
 * internal (Claude-shaped) MCP format.
 */
export function grantAgentMcpHttp(
  spec: AgentMcpServerSpec,
  ctx: AgentToolContext,
): HttpMcpServerEntry {
  const port = ensureListener().port;
  servers.set(spec.name, spec);
  return {
    type: 'http',
    url: `http://127.0.0.1:${port}/mcp/${spec.name}`,
    headers: { Authorization: `Bearer ${tokenFor(ctx)}` },
    alwaysLoad: spec.alwaysLoad ? (true as const) : undefined,
  };
}

/**
 * The entry of an MCP server a mounted route serves at `path`, opened by the
 * thread's token (the route asks {@link agentContextFor}). `upstream` holds the
 * headers the route adds to what it sends on ({@link upstreamHeadersFor}).
 */
export function grantAgentHttpRoute(
  path: string,
  ctx: AgentToolContext,
  upstream: Record<string, string> = {},
): HttpMcpServerEntry {
  const token = tokenFor(ctx);
  const byPath = upstreamHeaders.get(token) ?? new Map<string, Record<string, string>>();
  upstreamHeaders.set(token, byPath.set(path, upstream));
  return {
    type: 'http',
    url: `http://127.0.0.1:${ensureListener().port}${path}`,
    headers: { Authorization: `Bearer ${token}` },
  };
}

/** The headers granted for the path a request's thread asks for. */
export function upstreamHeadersFor(req: Request): Record<string, string> {
  const token = bearerOf(req);
  return (token && upstreamHeaders.get(token)?.get(new URL(req.url).pathname)) || {};
}

/**
 * Serve `route` for every path under `prefix` (not `/mcp/`). Returns the
 * listener's base URL. Mounting again replaces the route.
 */
export function mountAgentHttpRoute(prefix: string, route: AgentHttpRoute): string {
  routes.set(prefix, route);
  return `http://127.0.0.1:${ensureListener().port}`;
}

/** Revoke the thread's token (thread deleted, or archived with no live agent). */
export function revokeAgentMcpHttp(threadId: string): void {
  recordedResults.delete(threadId);
  const token = tokenByThread.get(threadId);
  if (!token) return;
  grants.delete(token);
  upstreamHeaders.delete(token);
  tokenByThread.delete(threadId);
}

/** Whether the thread holds a token (for tests and diagnostics). */
export function hasAgentMcpHttpGrant(threadId: string): boolean {
  return tokenByThread.has(threadId);
}

/** Stop the listener and drop every grant (runner shutdown / tests). */
export function stopAgentMcpHttp(): void {
  grants.clear();
  upstreamHeaders.clear();
  tokenByThread.clear();
  servers.clear();
  routes.clear();
  recordedResults.clear();
  listener?.stop(true);
  listener = null;
}
