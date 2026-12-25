// Regression: every page load asks the models of every dynamic provider, and
// the runner spawned a probe for each one, the ones whose CLI is not installed
// included (a shell per missing CLI on Windows, answered as `agent_error`).
import { beforeEach, describe, expect, it, vi, mock } from 'bun:test';

import { Hono } from 'hono';

const mocks = (() => ({
  installed: vi.fn(),
  discoverAcp: vi.fn(),
  discoverPi: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn() },
  keyEnv: vi.fn(),
}))();

mock.module('@funny/core/git', () => ({ getNativeGit: vi.fn() }));
mock.module('@funny/core/agents', () => ({
  discoverAcpModels: mocks.discoverAcp,
  discoverPiModels: mocks.discoverPi,
}));
mock.module('../../lib/data-dir.js', () => ({ DATA_DIR: '/tmp/model-discovery-test' }));
mock.module('../../lib/logger.js', () => ({ log: mocks.log }));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: {} }));
mock.module('@funny/core/agents/claude-executable', () => ({
  resetClaudeExecutableCache: vi.fn(),
}));
mock.module('../../utils/provider-detection.js', () => ({
  getAvailableProviders: vi.fn(),
  providerCommandInstalled: mocks.installed,
  resetProviderCache: vi.fn(),
}));
mock.module('../../services/service-registry.js', () => ({ getServices: () => ({}) }));
mock.module('../../services/agent-startup/agent-env.js', () => ({
  loadProviderKeyEnv: mocks.keyEnv,
}));
mock.module('../../services/provider-setup.js', () => ({
  isInstallableProvider: () => false,
  providerSetupStatus: vi.fn(),
  startProviderInstall: vi.fn(),
}));

import { registerSystemRoutes } from '../../app/system-routes.js';
import type { HonoEnv } from '../../types/hono-env.js';

function createApp(userId?: string) {
  const app = new Hono<HonoEnv>();
  if (userId) {
    app.use('*', async (c, next) => {
      c.set('userId', userId);
      await next();
    });
  }
  registerSystemRoutes(app);
  return app;
}

describe('GET /api/system/:provider/models', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.discoverAcp.mockResolvedValue({
      ok: true,
      models: [{ modelId: 'm1', name: 'Model 1' }],
      currentModelId: 'm1',
    });
  });

  it('answers a provider whose CLI is missing without starting a probe', async () => {
    mocks.installed.mockReturnValue(false);

    const res = await createApp().request('/api/system/cursor/models');
    const body = await res.json();

    expect(mocks.discoverAcp).not.toHaveBeenCalled();
    expect(body).toMatchObject({ ok: false, reason: 'spawn_failed' });
    expect(body.message).toContain('not installed');
  });

  // The key saved in funny can be Grok's only credential on the runner.
  it('asks a provider with an API key using the key the user saved', async () => {
    mocks.installed.mockReturnValue(true);
    mocks.keyEnv.mockResolvedValue({ XAI_API_KEY: 'xai-test' });

    await createApp('u1').request('/api/system/grok/models');

    expect(mocks.keyEnv).toHaveBeenCalledWith('u1', 'grok');
    expect(mocks.discoverAcp).toHaveBeenCalledWith(expect.objectContaining({ id: 'grok' }), {
      env: { XAI_API_KEY: 'xai-test' },
    });
  });

  it('a missing or unconfigured provider is not a warning; another failure is', async () => {
    mocks.installed.mockReturnValue(false);
    await createApp().request('/api/system/cursor/models');
    mocks.discoverPi.mockResolvedValue({ ok: false, reason: 'auth_required', message: 'no keys' });
    await createApp().request('/api/system/pi/models');
    expect(mocks.log.warn).not.toHaveBeenCalled();
    expect(mocks.log.info).toHaveBeenCalledTimes(2);

    mocks.installed.mockReturnValue(true);
    mocks.discoverAcp.mockResolvedValue({ ok: false, reason: 'agent_error', message: 'crashed' });
    await createApp().request('/api/system/opencode/models');
    expect(mocks.log.warn).toHaveBeenCalledWith(
      'model discovery failed',
      expect.objectContaining({ reason: 'agent_error' }),
    );
  });

  // Regression: Antigravity answered an empty list once, the failure was kept
  // for fifteen minutes and the picker dropped the provider meanwhile.
  it('asks again when an installed provider answers an empty list', async () => {
    mocks.installed.mockReturnValue(true);
    mocks.discoverAcp.mockResolvedValueOnce({ ok: false, reason: 'no_models', message: 'empty' });

    const res = await createApp().request('/api/system/antigravity/models');

    expect(await res.json()).toMatchObject({ ok: true, currentModelId: 'm1' });
    expect(mocks.discoverAcp).toHaveBeenCalledTimes(2);
  });

  it('does not keep a passing failure: the next request asks the provider', async () => {
    mocks.installed.mockReturnValue(true);
    const app = createApp();
    mocks.discoverAcp.mockResolvedValueOnce({ ok: false, reason: 'timeout', message: 'slow' });

    const first = await app.request('/api/system/antigravity/models');
    expect(await first.json()).toMatchObject({ ok: false, reason: 'timeout' });
    const second = await app.request('/api/system/antigravity/models');
    expect(await second.json()).toMatchObject({ ok: true });
  });

  it('keeps serving the last good list after a passing failure', async () => {
    mocks.installed.mockReturnValue(true);
    const app = createApp();
    await app.request('/api/system/antigravity/models');
    mocks.discoverAcp.mockResolvedValueOnce({ ok: false, reason: 'timeout', message: 'slow' });
    await app.request('/api/system/antigravity/models?refresh=1');

    const res = await app.request('/api/system/antigravity/models');
    expect(await res.json()).toMatchObject({ ok: true, currentModelId: 'm1' });
  });

  it('keeps a missing sign-in, and does not ask twice for it', async () => {
    mocks.installed.mockReturnValue(true);
    const app = createApp();
    mocks.discoverAcp.mockResolvedValue({ ok: false, reason: 'auth_required', message: 'sign in' });
    await app.request('/api/system/cursor/models');
    await app.request('/api/system/cursor/models');
    expect(mocks.discoverAcp).toHaveBeenCalledTimes(1);
  });

  it('probes a provider whose CLI is installed', async () => {
    mocks.installed.mockReturnValue(true);

    const res = await createApp().request('/api/system/opencode/models');

    expect(mocks.discoverAcp).toHaveBeenCalledTimes(1);
    expect(await res.json()).toMatchObject({ ok: true, currentModelId: 'm1' });
  });
});
