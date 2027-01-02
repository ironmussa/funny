import type { AgentProvider, PermissionMode } from '@funny/shared';
import { offeredThreadModels } from '@funny/shared/contracts/agent-thread-models';
import { deniesShell } from '@funny/shared/tool-policy';

import { log } from '../../lib/logger.js';
import { claudeProfileEnv } from '../../utils/claude-profile-paths.js';
import type { RuntimeThreadRecord } from '../server-interfaces.js';
import { getServices } from '../service-registry.js';
import type { AgentMcpServers } from './load-mcp-servers.js';

export interface ActiveAgentProfile {
  profile: { id: string; name: string; provider: string } | null;
  env: Record<string, string>;
}

const NO_PROFILE = (): ActiveAgentProfile => ({ profile: null, env: {} });

/**
 * Resolve the effective agent execution profile for the thread's project +
 * user. A profile only applies when it targets the provider being started.
 */
export async function resolveActiveAgentProfile(
  thread: RuntimeThreadRecord | undefined,
  provider: AgentProvider,
): Promise<ActiveAgentProfile> {
  if (!thread?.projectId || !thread?.userId) return NO_PROFILE();
  const resolved = await getServices().agentProfiles.resolveEffectiveProfile(
    thread.projectId,
    thread.userId,
  );
  if (!resolved.profile || resolved.profile.provider !== provider) return NO_PROFILE();

  // Resolve home-relative paths on the runner that launches the agent, not
  // on the server that stores the profile.
  return {
    ...resolved,
    env: {
      ...resolved.env,
      ...claudeProfileEnv(resolved.env.CLAUDE_CONFIG_DIR),
    },
  };
}

/**
 * Inject the always-present `funny` server (watchers, background jobs,
 * sub-threads, thread search) on EVERY spawn, whatever the
 * agent: loopback HTTP with the thread's token, so the handlers run in the
 * runner with the spawn's threadId/userId. Tool `mcp__funny__funny_watch`,
 * auto-allowed by the `mcp__funny__*` wildcard in sdk-claude.
 */
export async function withWatchMcpServer(
  threadId: string,
  userId: string | undefined,
  mcpServers: AgentMcpServers | undefined,
  thread?: {
    isScratch?: boolean | null;
    projectId?: string | null;
    readOnly?: number | boolean | null;
    runtime?: string | null;
    source?: string | null;
    toolPolicy?: string | null;
  },
  /** What this start denies: decides funny's command tools and `funny_spawn_thread`. */
  start: { disallowedTools?: string[]; permissionMode?: PermissionMode } = {},
): Promise<AgentMcpServers | undefined> {
  if (!userId) return mcpServers;
  const {
    canScheduleWakes,
    canUseAutomationTools,
    canUseFactoryTools,
    canReportFindings,
    canSpawnThreads,
    spawnedThreadMode,
    offersAutomationTools,
    offersCommandTools,
    offersSecretRequests,
  } = await import('../thread-context.js');
  const { FUNNY_MCP_SERVER } = await import('../agent-watch-tool.js');
  const { grantAgentMcpHttp } = await import('../agent-mcp-http.js');
  const { hasProjectFactory } = await import('../agent-factory-tools.js');
  const { secretRequestsSupported } = await import('./secret-requests-support.js');
  // Asked at every start, so turning a factory on shows the tools on the next one.
  const spawnTool = canSpawnThreads(thread, start.permissionMode);
  const owner = spawnTool ? await ownerPreferences(userId, 'spawn models') : null;
  const factoryTools = canUseFactoryTools(thread) && (await hasProjectFactory(threadId));
  return {
    ...(mcpServers ?? {}),
    [FUNNY_MCP_SERVER.name]: grantAgentMcpHttp(FUNNY_MCP_SERVER, {
      threadId,
      userId,
      scheduledWakes: canScheduleWakes(thread),
      factoryTools,
      // The factory tools' rule, without the factory (openspec project-orchestrator-tools).
      issueTools: canUseFactoryTools(thread),
      // The same threads: the owner's settings are for a thread only they write to.
      settingsTool: canUseFactoryTools(thread),
      findingReports: canReportFindings(thread),
      // The thread's tool policy: an orchestrator gets the thread, watcher and
      // factory tools only (openspec agent-tool-policy).
      automationTools: canUseAutomationTools(thread) && offersAutomationTools(thread),
      secretRequests: secretRequestsSupported() && offersSecretRequests(thread),
      // The automation tools' threads: its owner's own, with nobody else's text in it.
      secretDeletion: canUseAutomationTools(thread) && offersSecretRequests(thread),
      commandTools:
        offersCommandTools(thread) && !deniesShell(start.disallowedTools, start.permissionMode),
      spawnTool,
      spawnMode: spawnedThreadMode(thread),
      spawnModels: offeredThreadModels(owner?.agentThreadModels),
    }),
  };
}

/**
 * The thread owner's preferences, or null when they cannot be read. A failed
 * read must never stop the agent from starting: it goes on without the desktop
 * tools, and with the default models for the threads it starts.
 */
async function ownerPreferences(userId: string, purpose: 'desktop tools' | 'spawn models') {
  try {
    return (await getServices().profile.getProfile(userId)) ?? null;
  } catch (error) {
    log.warn('Could not read the preferences of the thread owner', {
      namespace: 'agent',
      userId,
      purpose,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * What the desktop tools may do on this runner, or null for no tools. The
 * owner's Preferences decide on their own computer (`desktopToolsEnabled` is off
 * by default). A sandbox's desktop is the thread's own machine: everything is on.
 */
async function desktopGrant(userId: string) {
  const { isDesktopSandbox } = await import('../desktop-automation/sandbox-desktop.js');
  if (isDesktopSandbox()) {
    return {
      desktopFrames: true,
      desktopCursor: true,
      desktopHeaded: true,
      desktopSandbox: true,
    };
  }
  const profile = await ownerPreferences(userId, 'desktop tools');
  if (!profile?.desktopToolsEnabled) return null;
  return {
    desktopFrames: profile.desktopFramesEnabled !== false,
    desktopCursor: profile.desktopCursorEnabled !== false,
    desktopHeaded: profile.desktopHeadedEnabled === true,
  };
}

/**
 * Add the `funny_desktop` server (operate desktop apps through agent-desktop)
 * for a thread `canUseDesktop` allows, when `desktopGrant` does too and this
 * runner can offer it (agent-desktop installed, a graphical session).
 */
export async function withDesktopMcpServer(
  threadId: string,
  thread: RuntimeThreadRecord | undefined,
  mcpServers: AgentMcpServers | undefined,
  /** What this start denies: without a shell, `desktop_launch` is not offered. */
  start: { disallowedTools?: string[]; permissionMode?: PermissionMode } = {},
): Promise<AgentMcpServers | undefined> {
  const userId = thread?.userId;
  if (!userId) return mcpServers;
  const { canUseDesktop, offersDesktop } = await import('../thread-context.js');
  const { usableAssetsDir } = await import('../assets-dir.js');
  if (!canUseDesktop(thread) || !offersDesktop(thread)) return mcpServers;
  const { canOfferDesktopTools } = await import('../desktop-automation/desktop-availability.js');
  if (!canOfferDesktopTools()) return mcpServers;
  const grant = await desktopGrant(userId);
  if (!grant) return mcpServers;
  const { DESKTOP_MCP_SERVER } = await import('../desktop-automation/desktop-mcp-server.js');
  const { grantAgentMcpHttp } = await import('../agent-mcp-http.js');
  return {
    ...(mcpServers ?? {}),
    [DESKTOP_MCP_SERVER.name]: grantAgentMcpHttp(DESKTOP_MCP_SERVER, {
      threadId,
      userId,
      assetsDir: usableAssetsDir(userId),
      ...grant,
      desktopLaunch: !deniesShell(start.disallowedTools, start.permissionMode),
    }),
  };
}

/**
 * Add the `funny_device` server (Android emulators and connected physical
 * devices via adb) when `adb` is installed on the runner and the thread may use
 * its devices: the host's (same gate as desktop tools), or the Android of its own
 * sandbox (`canUseDevice`). Kill switch:
 * `FUNNY_DEVICE_TOOLS=0`.
 */
export async function withDeviceMcpServer(
  threadId: string,
  thread: RuntimeThreadRecord | undefined,
  mcpServers: AgentMcpServers | undefined,
  cwd?: string,
): Promise<AgentMcpServers | undefined> {
  const userId = thread?.userId;
  if (!userId) return mcpServers;
  const { canUseDevice, offersDesktop } = await import('../thread-context.js');
  const { usableAssetsDir } = await import('../assets-dir.js');
  if (!canUseDevice(thread) || !offersDesktop(thread)) return mcpServers;
  const { canOfferDeviceTools } = await import('../device-automation/device-adb.js');
  if (!canOfferDeviceTools()) return mcpServers;
  const { DEVICE_MCP_SERVER } = await import('../device-automation/device-mcp-server.js');
  const { grantAgentMcpHttp } = await import('../agent-mcp-http.js');
  return {
    ...(mcpServers ?? {}),
    [DEVICE_MCP_SERVER.name]: grantAgentMcpHttp(DEVICE_MCP_SERVER, {
      threadId,
      userId,
      assetsDir: usableAssetsDir(userId),
      cwd,
    }),
  };
}

/**
 * Inject the `funny_browser` server (agent browser tools over the thread's
 * browser session). Every agent gets the same loopback HTTP server, whatever
 * its provider. Kill switch: `FUNNY_BROWSER_TOOLS=0`.
 */
export async function withBrowserMcpServer(
  threadId: string,
  userId: string | undefined,
  mcpServers: AgentMcpServers | undefined,
  cwd?: string,
  readOnly = false,
): Promise<AgentMcpServers | undefined> {
  if (!userId || process.env.FUNNY_BROWSER_TOOLS === '0') return mcpServers;
  const { BROWSER_MCP_SERVER } = await import('../browser-automation/browser-mcp-server.js');
  const { grantAgentMcpHttp } = await import('../agent-mcp-http.js');
  const { usableAssetsDir } = await import('../assets-dir.js');
  return {
    ...(mcpServers ?? {}),
    [BROWSER_MCP_SERVER.name]: grantAgentMcpHttp(BROWSER_MCP_SERVER, {
      threadId,
      userId,
      cwd,
      assetsDir: usableAssetsDir(userId),
      readOnly,
    }),
  };
}
