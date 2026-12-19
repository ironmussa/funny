import { beforeEach, describe, expect, it, vi, mock } from 'bun:test';

import { Hono } from 'hono';

const mocks = (() => ({
  resolveProfile: vi.fn(),
  setupStatus: vi.fn(),
  startInstall: vi.fn(),
  providerKey: vi.fn(),
}))();

mock.module('@funny/core/git', () => ({ getNativeGit: vi.fn() }));
mock.module('../../lib/data-dir.js', () => ({ DATA_DIR: '/tmp/provider-route-test' }));
mock.module('../../lib/logger.js', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: {} }));
mock.module('@funny/core/agents/claude-executable', () => ({
  resetClaudeExecutableCache: vi.fn(),
}));
mock.module('../../utils/provider-detection.js', () => ({
  getAvailableProviders: vi.fn(),
  providerCommandInstalled: vi.fn(),
  resetProviderCache: vi.fn(),
}));
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    profile: { getProviderKey: mocks.providerKey },
    agentProfiles: { resolveEffectiveProfile: mocks.resolveProfile },
  }),
}));
mock.module('../../services/provider-setup.js', () => ({
  isInstallableProvider: (provider: string) => ['claude', 'codex'].includes(provider),
  providerSetupStatus: mocks.setupStatus,
  startProviderInstall: mocks.startInstall,
}));

import { registerSystemRoutes } from '../../app/system-routes.js';
import type { HonoEnv } from '../../types/hono-env.js';

function createApp(authenticated = true) {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    if (authenticated) c.set('userId', 'user-1');
    await next();
  });
  registerSystemRoutes(app);
  return app;
}

describe('provider setup routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.providerKey.mockResolvedValue(null);
    mocks.resolveProfile.mockResolvedValue({
      profile: { provider: 'claude' },
      env: { CLAUDE_CONFIG_DIR: '~/.claude-goliiive' },
    });
    mocks.setupStatus.mockResolvedValue({ provider: 'claude', auth: 'required' });
    mocks.startInstall.mockReturnValue(true);
  });

  it.each(['GET', 'POST'])('%s uses the authenticated user’s project profile', async (method) => {
    const res = await createApp().request(
      '/api/system/providers/claude/setup?projectId=project-1',
      {
        method,
      },
    );
    expect(res.status).toBe(method === 'GET' ? 200 : 202);
    expect(mocks.resolveProfile).toHaveBeenCalledWith('project-1', 'user-1');
    expect(mocks.setupStatus).toHaveBeenCalledWith('claude', false, {
      claudeConfigDir: '~/.claude-goliiive',
    });
  });

  it.each([
    ['claude', ''],
    ['codex', '?projectId=project-1'],
  ])('preserves default setup for %s without a Claude profile', async (provider, query) => {
    const res = await createApp().request(`/api/system/providers/${provider}/setup${query}`);
    expect(res.status).toBe(200);
    expect(mocks.resolveProfile).not.toHaveBeenCalled();
    expect(mocks.setupStatus).toHaveBeenCalledWith(provider, false, {});
  });

  it.each(['GET', 'POST'])(
    '%s rejects unauthenticated setup before resolving profiles',
    async (method) => {
      const res = await createApp(false).request(
        '/api/system/providers/claude/setup?projectId=project-1',
        {
          method,
        },
      );
      expect(res.status).toBe(401);
      expect(mocks.resolveProfile).not.toHaveBeenCalled();
      expect(mocks.setupStatus).not.toHaveBeenCalled();
      expect(mocks.startInstall).not.toHaveBeenCalled();
    },
  );
});
