import type { AgentProvider, PermissionMode } from '@funny/shared';

import type { RuntimeThreadRecord } from '../server-interfaces.js';
import { isReadOnlyThread, offersBrowser, offersProjectMcp } from '../thread-context.js';
import {
  withBrowserMcpServer,
  withDesktopMcpServer,
  withDeviceMcpServer,
  withWatchMcpServer,
} from './agent-profile.js';
import { loadProjectMcpServers, type AgentMcpServers } from './load-mcp-servers.js';
import { loadSignedInServers } from './signed-in-servers.js';

/** What a start's agent is offered: its MCP servers and the tools it is denied. */
export interface AgentTooling {
  disallowedTools?: string[];
  mcpServers?: AgentMcpServers;
}

/**
 * Resolve the MCP servers and tool restrictions for a spawn: project MCP
 * servers (when none were explicitly provided), then funny's own servers (`funny`, `funny_browser`, `funny_desktop`), which every
 * agent reaches the same way.
 */
export async function resolveAgentTooling(input: {
  threadId: string;
  thread: RuntimeThreadRecord | undefined;
  /** Undefined for scratch threads — there is no project MCP context. */
  projectPath: string | undefined;
  provider: AgentProvider;
  mcpServers?: AgentMcpServers;
  disallowedTools?: string[];
  /** With the denied tools, decides whether funny's command and spawn tools are offered. */
  permissionMode?: PermissionMode;
  claudeConfigDir?: string;
  /** Thread working directory (browser `upload` sandbox; project MCP servers are only injected when it is not the project directory). */
  cwd?: string;
}): Promise<AgentTooling> {
  const { threadId, thread, projectPath, provider } = input;
  // The thread's tool policy decides which servers it is offered (openspec
  // agent-tool-policy): an orchestrator gets `funny` alone.
  const otherServers = offersProjectMcp(thread);
  let mcpServers = otherServers ? input.mcpServers : undefined;
  if (otherServers && !mcpServers && projectPath) {
    mcpServers = await loadProjectMcpServers(threadId, projectPath, provider, {
      claudeConfigDir: input.claudeConfigDir,
      cwd: input.cwd,
      signIns: await loadSignedInServers(thread),
    });
  }

  const start = { disallowedTools: input.disallowedTools, permissionMode: input.permissionMode };
  const withWatch = await withWatchMcpServer(threadId, thread?.userId, mcpServers, thread, start);
  const withBrowser = offersBrowser(thread)
    ? await withBrowserMcpServer(
        threadId,
        thread?.userId,
        withWatch,
        input.cwd,
        thread ? isReadOnlyThread(thread) : false,
      )
    : withWatch;
  const withDesktop = await withDesktopMcpServer(threadId, thread, withBrowser, start);
  return {
    disallowedTools: input.disallowedTools,
    mcpServers: await withDeviceMcpServer(threadId, thread, withDesktop, input.cwd),
  };
}
