import { resolve } from 'node:path';

import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { getProviderResourceDescriptor, type AgentProvider, type McpServer } from '@funny/shared';
import type { McpConnectionValue } from '@funny/shared/runner-data-operations';

import { log } from '../../lib/logger.js';
import { listConfiguredClaudeMcpServers, listMcpServers } from '../mcp-service.js';

/** The fields of a configured server that are injected into an agent's `mcpServers` map. */
export type ProjectMcpServerEntry = Pick<McpServer, 'type'> &
  Partial<Pick<McpServer, 'url' | 'command' | 'args' | 'headers' | 'env'>>;

/**
 * One entry of an agent's `mcpServers` map: an SDK server config (funny's own
 * loopback servers), a project server converted by `toSdkEntry`, or a Deep
 * Agent template's stored server (an `McpServer`, which carries its `name`).
 */
export type AgentMcpServerEntry = McpServerConfig | ProjectMcpServerEntry | McpServer;

/** An agent's MCP servers, keyed by server name, as handed to the orchestrator. */
export type AgentMcpServers = Record<string, AgentMcpServerEntry>;

/**
 * Claude.ai connectors (`claude.ai Gmail`, …) are loaded by the Claude CLI
 * itself, authenticated through the user's claude.ai account. Re-sending them
 * as plain `http` servers gives the CLI an unauthenticated duplicate: it marks
 * them failed / needs-auth and holds the session `init` for its 30 s MCP
 * connect timeout, so every thread waited ~30 s before its first event.
 */
function isClaudeAiConnector(name: string): boolean {
  return name.startsWith('claude.ai ') || name.startsWith('claude_ai_');
}

/**
 * Loads enabled project MCP servers and converts them to the orchestrator's
 * record-shape. Pulled out of agent-lifecycle so the parent doesn't need to
 * import mcp-service.
 *
 * Servers are filtered by the EFFECTIVE provider's resource descriptor (the
 * same shared source the resolver/composer use), so a provider only ever
 * receives MCP servers whose transport it supports. Claude's descriptor allows
 * all transports, so its behavior is unchanged. The ACP adapter's
 * capability filter remains as a second line of defense.
 *
 * Claude reads its MCP config itself (`settingSources: ['user', 'project']`),
 * keyed by its working directory. So:
 * - agent in the project directory (local mode): nothing to inject, the CLI
 *   already has every server with the right enabled/disabled state;
 * - agent in a worktree: the CLI would look up `~/.claude.json` under the
 *   worktree path and miss the project's local-scope servers and disabled
 *   list, so they are read from the config files for the project path and
 *   passed explicitly. No `claude mcp list` here: it connects to every server
 *   and cost 2–4 s on every message.
 *
 * The servers the thread's owner signed in to in funny (openspec
 * mcp-sign-in-for-every-agent, D3) are added for every provider, also for
 * Claude in the project directory, under their own names: the agent then uses
 * the relay's entry instead of the one in its configuration.
 *
 * Returns undefined when no compatible servers are enabled (caller falls back
 * to its existing `mcpServers` argument).
 */
export async function loadProjectMcpServers(
  threadId: string,
  mcpProjectPath: string,
  provider: AgentProvider,
  options: { claudeConfigDir?: string; cwd?: string; signIns?: SignedInServers } = {},
): Promise<AgentMcpServers | undefined> {
  try {
    const descriptor = getProviderResourceDescriptor(provider);
    if (!descriptor.mcp.supported) return undefined;
    const { transports } = descriptor.mcp;
    const signIns = transports.includes('http') ? options.signIns : undefined;
    const ownConfig = claudeLoadsItsOwnConfig(provider, mcpProjectPath, options.cwd);
    if (ownConfig && !signIns?.connections.length) return undefined;

    const serverListResult = await listServersForAgent(mcpProjectPath, provider, {
      claudeConfigDir: options.claudeConfigDir,
    });
    if (serverListResult.isErr()) {
      log.warn('Failed to list project MCP servers', {
        namespace: 'agent',
        threadId,
        error: String(serverListResult.error),
      });
      return undefined;
    }

    const configured = serverListResult.value;
    const enabledServers = ownConfig ? [] : configured.filter((s) => isInjectable(s, transports));
    const signedIn = (signIns?.connections ?? []).filter((c) => isUsable(c, configured));
    if (enabledServers.length === 0 && signedIn.length === 0) return undefined;

    log.info('Loaded project MCP servers', {
      namespace: 'agent',
      threadId,
      count: enabledServers.length,
      names: enabledServers.map((s) => s.name),
      signedIn: signedIn.map((c) => c.serverName),
      serversWithHeaders: enabledServers
        .filter((s) => s.headers && Object.keys(s.headers).length > 0)
        .map((s) => s.name),
    });

    return Object.fromEntries([
      ...enabledServers.map((srv) => [srv.name, toSdkEntry(srv)] as const),
      ...signedIn.map(
        (c) => [c.serverName, signIns!.entry(c, configuredFor(c, configured)?.headers)] as const,
      ),
    ]);
  } catch (e) {
    log.warn('Error loading project MCP servers', {
      namespace: 'agent',
      threadId,
      error: String(e),
    });
    return undefined;
  }
}

/** The sign-ins a start may use, and the relay's entry for each. */
export interface SignedInServers {
  connections: McpConnectionValue[];
  /** `headers`: the ones configured for the server, which the relay adds. */
  entry: (connection: McpConnectionValue, headers: McpServer['headers']) => ProjectMcpServerEntry;
}

const sameAddress = (a: string, b: string | undefined) =>
  b !== undefined && URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href;

const configuredFor = (connection: McpConnectionValue, configured: readonly McpServer[]) =>
  configured.find(({ name }) => name === connection.serverName);

/**
 * A server the member turned off stays off, and one whose configured address is
 * not the one they signed in to (a repository can change `.mcp.json`) is not
 * replaced. A provider without a list of its own gets every sign-in.
 */
function isUsable(connection: McpConnectionValue, configured: readonly McpServer[]): boolean {
  const server = configuredFor(connection, configured);
  if (!server) return true;
  return !server.disabled && sameAddress(connection.serverUrl, server.url);
}

/** Claude running in the project directory already reads the same config. */
function claudeLoadsItsOwnConfig(
  provider: AgentProvider,
  projectPath: string,
  cwd: string | undefined,
): boolean {
  return provider === 'claude' && !!cwd && resolve(cwd) === resolve(projectPath);
}

function listServersForAgent(
  projectPath: string,
  provider: AgentProvider,
  profile: { claudeConfigDir?: string },
) {
  return provider === 'claude'
    ? listConfiguredClaudeMcpServers(projectPath, profile)
    : listMcpServers(projectPath, provider, profile);
}

function isInjectable(server: McpServer, transports: readonly McpServer['type'][]): boolean {
  return (
    !isClaudeAiConnector(server.name) &&
    !server.disabled &&
    server.status !== 'needs_auth' &&
    server.status !== 'error' &&
    transports.includes(server.type)
  );
}

/** The SDK's `mcpServers` record entry for one server. */
function toSdkEntry(srv: McpServer): ProjectMcpServerEntry {
  // Same shape as before: absent fields are omitted, not `undefined`.
  const entry: ProjectMcpServerEntry = { type: srv.type };
  if (srv.type === 'http' || srv.type === 'sse') {
    if (srv.url !== undefined) entry.url = srv.url;
  } else {
    if (srv.command !== undefined) entry.command = srv.command;
    if (srv.args !== undefined) entry.args = srv.args;
  }
  if (srv.headers) entry.headers = srv.headers;
  if (srv.env) entry.env = srv.env;
  return entry;
}
