/**
 * Behavioral test for the device-link fallback in the runner connect flow.
 *
 * Scenario: the runner boots with a STALE RUNNER_AUTH_SECRET in the environment
 * (e.g. left over from local dev) and no persisted credentials. The classic
 * registration is rejected with 401; instead of looping on the rejected secret
 * forever, the runner must fall back to device-link enrollment, persist the
 * delivered credentials, install the delivered per-runner forwarding key (in
 * module state — never in process.env, security M8/H1), and then resume.
 *
 * This drives initTeamMode end-to-end with a mocked gRPC transport, fetch, enrollment
 * client, and credentials store.
 */
import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';

// ── Mocks (hoisted) ────────────────────────────────────────
// All mock fns + state live in a hoisted block so the vi.mock factories (which
// are hoisted to the top of the module) can reference them safely.
const h = (() => {
  const credStore: { value: null | Record<string, unknown> } = { value: null };
  return {
    credStore,
    enrollRunner: vi.fn(async () => ({
      runnerId: 'r-enrolled',
      token: 'runner_enrolled',
      forwardingKey: 'delivered-key',
      ownerUserId: 'u-owner',
    })),
    saveRunnerCredentials: vi.fn((c: Record<string, unknown>) => {
      credStore.value = c;
    }),
    loadRunnerCredentials: vi.fn((serverUrl: string) =>
      credStore.value && credStore.value.serverUrl === serverUrl ? credStore.value : null,
    ),
    clearRunnerCredentials: vi.fn(() => {
      credStore.value = null;
    }),
  };
})();
// loadRunnerCredentials is referenced via h in the vi.mock factory below.
const { enrollRunner, saveRunnerCredentials, clearRunnerCredentials } = h;

mock.module('../../services/runner-enrollment.js', () => ({ enrollRunner: h.enrollRunner }));
mock.module('../../services/runner-credentials.js', () => ({
  saveRunnerCredentials: h.saveRunnerCredentials,
  loadRunnerCredentials: h.loadRunnerCredentials,
  clearRunnerCredentials: h.clearRunnerCredentials,
}));

mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { onEvent: vi.fn(() => () => {}) },
}));
// Runner-installed provider extensions are loaded from DATA_DIR on connect;
// keep the developer's ~/.funny/extensions out of the test.
const actualDataDir = { ...(await import('../../lib/data-dir.js')) };
mock.module('../../lib/data-dir.js', () => ({
  ...actualDataDir,
  DATA_DIR: '/nonexistent/funny-team-client-test',
}));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ projects: { listProjects: vi.fn(async () => []) } }),
}));

mock.module('../../services/grpc-team-transport.js', () => ({
  GrpcTeamTransport: class {
    start = vi.fn();
    shutdown = vi.fn();
    publish = vi.fn();
    request = vi.fn(async (eventType: string) =>
      eventType === 'data:get_builtin_providers' ? null : { success: true },
    );
  },
}));

// Imported after the mocks so team-client's import-time state sees them.
const { getRunnerForwardingKey, getRunnerOwnerUserId } = await import('../../lib/runner-keys.js');
const { initTeamMode, shutdownTeamMode } = await import('../../services/team-client.js');

describe('team-client device-link fallback on 401', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.credStore.value = null;
    process.env.RUNNER_GRPC_ENDPOINT = 'grpc.internal:50051';
    // Stale secret in env so maybeEnroll skips and we exercise the FALLBACK.
    process.env.RUNNER_AUTH_SECRET = 'stale-secret';
    delete process.env.RUNNER_INVITE_TOKEN;

    stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input);
        // Classic registration is rejected — triggers the device-link fallback.
        if (url.endsWith('/api/runners/register')) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }
        // After enrollment persists creds, resumeSession's heartbeat succeeds.
        if (url.endsWith('/api/runners/heartbeat')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }),
    );
  });

  afterEach(() => {
    shutdownTeamMode();
    unstubAllGlobals();
    delete process.env.RUNNER_AUTH_SECRET;
    delete process.env.RUNNER_GRPC_ENDPOINT;
  });

  test('rejected credentials fall back to enrollment and resume', async () => {
    await initTeamMode('http://srv.test');

    // The fallback ran: rejected creds cleared, then device-link enrollment.
    expect(clearRunnerCredentials).toHaveBeenCalled();
    expect(enrollRunner).toHaveBeenCalledTimes(1);

    // Delivered credentials were persisted (incl. the per-runner key + owner).
    expect(saveRunnerCredentials).toHaveBeenCalledWith(
      expect.objectContaining({
        serverUrl: 'http://srv.test',
        runnerId: 'r-enrolled',
        token: 'runner_enrolled',
        forwardingKey: 'delivered-key',
        ownerUserId: 'u-owner',
      }),
    );

    // The delivered key (not one derived from the stale secret) is in use, and
    // it was NOT written into the environment children inherit (security M8).
    expect(getRunnerForwardingKey()).toBe('delivered-key');
    expect(getRunnerOwnerUserId()).toBe('u-owner');
    expect(process.env.RUNNER_AUTH_SECRET).toBe('stale-secret');
    expect(Object.values(process.env)).not.toContain('delivered-key');
  });
});
