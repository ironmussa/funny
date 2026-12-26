import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { Hono } from 'hono';
import { okAsync } from 'neverthrow';

import type { HonoEnv } from '../../types/hono-env.js';

const BOUND_STATE = 'v1.eyJ1IjoidXNlci0xIn0.c2lnbmF0dXJl';

const {
  mockAddMcpServer,
  mockHandleOAuthCallback,
  mockListKnownMcpServers,
  mockListMcpServers,
  mockRemoveMcpServer,
  mockRequireProjectPath,
  mockResolveEffectiveProfile,
  mockStartOAuthFlow,
  mockToggleMcpServer,
} = (() => ({
  mockAddMcpServer: vi.fn(),
  mockHandleOAuthCallback: vi.fn(),
  mockListKnownMcpServers: vi.fn(),
  mockListMcpServers: vi.fn(),
  mockRemoveMcpServer: vi.fn(),
  mockRequireProjectPath: vi.fn(),
  mockResolveEffectiveProfile: vi.fn(),
  mockStartOAuthFlow: vi.fn(),
  mockToggleMcpServer: vi.fn(),
}))();

mock.module('../../services/mcp-service.js', () => ({
  addMcpServer: mockAddMcpServer,
  listKnownMcpServers: mockListKnownMcpServers,
  listMcpServers: mockListMcpServers,
  removeMcpServer: mockRemoveMcpServer,
  toggleMcpServer: mockToggleMcpServer,
  RECOMMENDED_SERVERS: [],
}));

mock.module('../../lib/logger.js', () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

mock.module('../../services/mcp-oauth.js', () => ({
  handleOAuthCallback: mockHandleOAuthCallback,
  startOAuthFlow: mockStartOAuthFlow,
}));

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    agentProfiles: {
      resolveEffectiveProfile: mockResolveEffectiveProfile,
    },
  }),
}));

mock.module('../../utils/path-scope.js', () => ({
  requireProjectPath: mockRequireProjectPath,
}));

import mcpApp from '../../routes/mcp.js';

function makeApp(userId = 'user-1') {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', userId);
    await next();
  });
  app.route('/mcp', mcpApp);
  return app;
}

describe('MCP routes', () => {
  beforeEach(() => {
    mockAddMcpServer.mockReset().mockReturnValue(okAsync(undefined));
    mockListKnownMcpServers
      .mockReset()
      .mockReturnValue(okAsync({ servers: [], provisional: true }));
    mockListMcpServers.mockReset().mockReturnValue(okAsync([]));
    mockRemoveMcpServer.mockReset().mockReturnValue(okAsync(undefined));
    mockRequireProjectPath.mockReset().mockResolvedValue(null);
    mockResolveEffectiveProfile.mockReset().mockResolvedValue({
      profile: { id: 'profile-1', provider: 'claude' },
      env: { CLAUDE_CONFIG_DIR: '/tmp/claude-work' },
    });
    mockStartOAuthFlow.mockReset().mockReturnValue(okAsync({ authUrl: 'https://auth.test' }));
    mockToggleMcpServer.mockReset().mockReturnValue(okAsync(undefined));
  });

  test('GET /servers passes profile-specific Claude config to the MCP service', async () => {
    const app = makeApp();

    const res = await app.request(
      '/mcp/servers?projectPath=%2Frepo&provider=claude&projectId=project-1',
    );

    expect(res.status).toBe(200);
    expect(mockRequireProjectPath).toHaveBeenCalledWith('/repo', 'user-1');
    expect(mockResolveEffectiveProfile).toHaveBeenCalledWith('project-1', 'user-1');
    expect(mockListMcpServers).toHaveBeenCalledWith('/repo', 'claude', {
      claudeConfigDir: '/tmp/claude-work',
    });
  });

  test('GET /servers?known=true answers without asking the provider CLI', async () => {
    const res = await makeApp().request(
      '/mcp/servers?projectPath=%2Frepo&provider=claude&projectId=project-1&known=true',
    );

    expect(await res.json()).toEqual({ servers: [], provisional: true });
    expect(mockListKnownMcpServers).toHaveBeenCalledWith('/repo', 'claude', {
      claudeConfigDir: '/tmp/claude-work',
    });
    expect(mockListMcpServers).not.toHaveBeenCalled();
  });

  test('POST /servers adds a server using the project Claude profile', async () => {
    const app = makeApp();

    const res = await app.request('/mcp/servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'ctx7',
        type: 'stdio',
        command: 'ctx7',
        projectPath: '/repo',
        projectId: 'project-1',
      }),
    });

    expect(res.status).toBe(200);
    expect(mockAddMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'ctx7',
        provider: 'claude',
        projectPath: '/repo',
        projectId: 'project-1',
        claudeConfigDir: '/tmp/claude-work',
      }),
    );
  });

  test('POST /oauth/start uses the same profile for list and OAuth state', async () => {
    const app = makeApp();
    mockListMcpServers.mockReturnValue(
      okAsync([
        {
          name: 'linear',
          type: 'http',
          url: 'https://mcp.linear.test/mcp',
          source: 'user',
        },
      ]),
    );

    const res = await app.request('/mcp/oauth/start', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Host': 'app.example.test',
        'X-Forwarded-Proto': 'https',
        'X-Funny-OAuth-State': BOUND_STATE,
      },
      body: JSON.stringify({
        serverName: 'linear',
        projectPath: '/repo',
        projectId: 'project-1',
        provider: 'claude',
      }),
    });

    expect(res.status).toBe(200);
    expect(mockListMcpServers).toHaveBeenCalledWith('/repo', 'claude', {
      claudeConfigDir: '/tmp/claude-work',
    });
    expect(mockStartOAuthFlow).toHaveBeenCalledWith(
      'linear',
      'https://mcp.linear.test/mcp',
      '/repo',
      'https://app.example.test',
      { projectId: 'project-1', claudeConfigDir: '/tmp/claude-work', state: BOUND_STATE },
    );
  });

  test('POST /oauth/start refuses a flow the server did not bind to this runner', async () => {
    const app = makeApp();
    mockListMcpServers.mockReturnValue(
      okAsync([{ name: 'linear', type: 'http', url: 'https://mcp.linear.test/mcp' }]),
    );
    const res = await app.request('/mcp/oauth/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverName: 'linear',
        projectPath: '/repo',
        projectId: 'project-1',
        provider: 'claude',
      }),
    });
    expect(res.status).toBe(400);
    expect(mockStartOAuthFlow).not.toHaveBeenCalled();
  });

  test('GET /oauth/callback answers JSON only — never HTML the server would relay', async () => {
    mockHandleOAuthCallback.mockResolvedValue({
      serverName: 'linear',
      success: false,
      error: '<script>alert(1)</script>',
    });
    const res = await makeApp().request(`/mcp/oauth/callback?code=c1&state=${BOUND_STATE}`);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ success: false, error: '<script>alert(1)</script>' });
    expect(mockHandleOAuthCallback).toHaveBeenCalledWith('c1', BOUND_STATE);
  });
});
