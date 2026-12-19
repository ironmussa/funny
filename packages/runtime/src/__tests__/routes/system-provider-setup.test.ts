import { beforeEach, describe, expect, it, vi, mock } from 'bun:test';

import { Hono } from 'hono';

const mocks = (() => ({
  resolveProfile: vi.fn(),
  setupStatus: vi.fn(),
  startInstall: vi.fn(),
  providerKey: vi.fn(),
  advertise: vi.fn(async () => {}),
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
mock.module('../../services/provider-advertisement.js', () => ({
  advertiseProviderState: mocks.advertise,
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

  it('a status read tells the server what it detected, except while an install runs', async () => {
    mocks.setupStatus.mockResolvedValue({ provider: 'claude', state: 'installed' });
    await createApp().request('/api/system/providers/claude/setup');
    expect(mocks.advertise).toHaveBeenCalledTimes(1);
    mocks.setupStatus.mockResolvedValue({ provider: 'claude', state: 'installing' });
    await createApp().request('/api/system/providers/claude/setup');
    expect(mocks.advertise).toHaveBeenCalledTimes(1);
  });

  it('an install tells the server about the provider once it is there, not before', async () => {
    const res = await createApp().request('/api/system/providers/claude/setup', { method: 'POST' });
    expect(res.status).toBe(202);
    const [provider, onInstalled] = mocks.startInstall.mock.calls[0];
    expect(provider).toBe('claude');
    expect(mocks.advertise).not.toHaveBeenCalled();
    await onInstalled();
    expect(mocks.advertise).toHaveBeenCalledTimes(1);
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
