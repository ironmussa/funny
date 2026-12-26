/**
 * What a start offers by the thread's tool policy (openspec agent-tool-policy):
 * an orchestrator gets funny's own server with the thread, watcher and factory
 * tools, and no browser, desktop, project or user MCP server.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const mocks = {
  loadProjectMcpServers: vi.fn(async (..._args: unknown[]) => ({
    'project-server': { name: 'project-server' },
  })),
};

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/agent-startup/load-mcp-servers.js', () => ({
  loadProjectMcpServers: (...args: unknown[]) => mocks.loadProjectMcpServers(...args),
}));
mock.module('../../services/agent-startup/signed-in-servers.js', () => ({
  loadSignedInServers: async () => undefined,
}));
mock.module('../../services/remote-thread-data-client.js', () => ({}));
// The grant answers the flags it was given, so a test reads which tool groups are listed.
mock.module('../../services/agent-mcp-http.js', () => ({
  grantAgentMcpHttp: (server: { name: string }, ctx: Record<string, unknown>) => ({
    name: server.name,
    ctx,
  }),
}));
mock.module('../../services/agent-watch-tool.js', () => ({ FUNNY_MCP_SERVER: { name: 'funny' } }));
mock.module('../../services/agent-factory-tools.js', () => ({
  hasProjectFactory: async () => true,
}));
mock.module('../../services/agent-startup/secret-requests-support.js', () => ({
  secretRequestsSupported: () => true,
}));
mock.module('../../services/browser-automation/browser-mcp-server.js', () => ({
  BROWSER_MCP_SERVER: { name: 'funny_browser' },
}));
mock.module('../../services/desktop-automation/desktop-mcp-server.js', () => ({
  DESKTOP_MCP_SERVER: { name: 'funny_desktop' },
}));
mock.module('../../services/desktop-automation/desktop-availability.js', () => ({
  canOfferDesktopTools: () => true,
}));
mock.module('../../services/device-automation/device-mcp-server.js', () => ({
  DEVICE_MCP_SERVER: { name: 'funny_device' },
}));
mock.module('../../services/device-automation/device-adb.js', () => ({
  canOfferDeviceTools: () => true,
}));
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    profile: { getProfile: async () => ({ desktopToolsEnabled: true }) },
  }),
}));

import { resolveAgentTooling } from '../../services/agent-startup/agent-tooling.js';
import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';

const stored = (id: string) => JSON.stringify({ id, allowedTools: [], disallowedTools: [] });

function thread(toolPolicy: string | null): RuntimeThreadRecord {
  return {
    id: 't1',
    userId: 'user-1',
    projectId: 'proj-1',
    mode: 'local',
    status: 'pending',
    source: 'web',
    runtime: 'local',
    toolPolicy,
  } as RuntimeThreadRecord;
}

const resolve = (toolPolicy: string | null) =>
  resolveAgentTooling({
    threadId: 't1',
    thread: thread(toolPolicy),
    projectPath: '/tmp/repo',
    provider: 'claude',
    cwd: '/tmp/repo',
  });

/** The flags the `funny` server was granted with. */
function funnyGrant(servers: unknown): Record<string, unknown> {
  // SAFETY: the grant mock above answers `{ name, ctx }` for every server.
  return (servers as Record<string, { ctx: Record<string, unknown> }>).funny!.ctx;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('an orchestrator thread', () => {
  test('is offered funny alone: no browser, desktop or project MCP server', async () => {
    const tooling = await resolve(stored('orchestrator'));
    expect(Object.keys(tooling.mcpServers ?? {})).toEqual(['funny']);
    expect(mocks.loadProjectMcpServers).not.toHaveBeenCalled();
  });

  test('gets the thread, watcher and factory tools; no command, automation or secret tool', async () => {
    const tooling = await resolve(stored('orchestrator'));
    expect(funnyGrant(tooling.mcpServers)).toMatchObject({
      scheduledWakes: true,
      factoryTools: true,
      commandTools: false,
      automationTools: false,
      secretRequests: false,
    });
  });

  test('servers a caller passes explicitly are not offered either', async () => {
    const tooling = await resolveAgentTooling({
      threadId: 't1',
      thread: thread(stored('orchestrator')),
      projectPath: '/tmp/repo',
      provider: 'claude',
      cwd: '/tmp/repo',
      mcpServers: { 'chrome-devtools': { name: 'chrome-devtools' } } as never,
    });
    expect(Object.keys(tooling.mcpServers ?? {})).toEqual(['funny']);
  });
});

describe.each([
  ['a Default thread', stored('default')],
  ['a thread from before the change', null],
])('%s', (_name, toolPolicy) => {
  test('is offered the project servers, the browser and the desktop, as today', async () => {
    const tooling = await resolve(toolPolicy);
    expect(Object.keys(tooling.mcpServers ?? {}).sort()).toEqual([
      'funny',
      'funny_browser',
      'funny_desktop',
      'funny_device',
      'project-server',
    ]);
  });

  test('gets every tool group of funny', async () => {
    const tooling = await resolve(toolPolicy);
    expect(funnyGrant(tooling.mcpServers)).toMatchObject({
      commandTools: true,
      automationTools: true,
      secretRequests: true,
      factoryTools: true,
    });
  });
});

describe("funny's command tools follow the start's decision about Bash", () => {
  test.each([
    ['an automation', ['Edit', 'Write', 'Bash', 'NotebookEdit'], 'autoEdit', false],
    ['an owner who denied Bash', ['Bash'], 'confirmEdit', false],
    ['ask mode', [], 'ask', false],
    ['Bash on ask: offered, and paused by the hook', [], 'confirmEdit', true],
    ['another tool denied', ['WebFetch'], 'autoEdit', true],
  ] as const)('%s', async (_name, denied, permissionMode, offered) => {
    const tooling = await resolveAgentTooling({
      threadId: 't1',
      thread: thread(stored('default')),
      projectPath: '/tmp/repo',
      provider: 'claude',
      cwd: '/tmp/repo',
      disallowedTools: [...denied],
      permissionMode,
    });
    expect(funnyGrant(tooling.mcpServers).commandTools).toBe(offered);
  });
});

// A child gets its owner's Default policy: a thread held below it may not start one.
describe('funny_spawn_thread follows what holds the thread', () => {
  test.each([
    ['an ordinary thread', 'web', 'default', 'autoEdit', true],
    ['an orchestrator', 'web', 'orchestrator', 'autoEdit', true],
    ['an automation', 'automation', 'default', 'autoEdit', false],
    ['ask mode', 'web', 'default', 'ask', false],
  ] as const)('%s', async (_name, source, policy, permissionMode, offered) => {
    const tooling = await resolveAgentTooling({
      threadId: 't1',
      // No denied tools: an automation's wake does not carry its override.
      thread: { ...thread(stored(policy)), source },
      projectPath: '/tmp/repo',
      provider: 'claude',
      cwd: '/tmp/repo',
      permissionMode,
    });
    expect(funnyGrant(tooling.mcpServers).spawnTool).toBe(offered);
  });
});
