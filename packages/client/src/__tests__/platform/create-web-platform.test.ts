import { afterEach, describe, expect, test } from 'bun:test';

import { createEndpointPolicy, type DesktopCapability } from '@funny/client-core';

import { createWebPlatform } from '@/platform/web/create-web-platform';

const noopToast = () => {};

function createFakeDesktopCapability(): DesktopCapability {
  return {
    instanceId: 'desktop-instance-1',
    settings: {
      get: async () => ({
        serverMode: 'local',
        remoteServerUrl: null,
        localServerPort: 3001,
        startLocalRunner: true,
        embeddedBrowserEnabled: true,
      }),
      update: async () => ({
        ok: true,
        settings: {
          serverMode: 'local',
          remoteServerUrl: null,
          localServerPort: 3001,
          startLocalRunner: true,
          embeddedBrowserEnabled: true,
        },
      }),
    },
    browser: {
      setBounds: async () => {},
      captureStill: async () => null,
    },
  };
}

afterEach(() => {
  // SAFETY: test cleanup removes the mock preload bridge attached to `window`.
  delete (window as { funnyDesktop?: DesktopCapability }).funnyDesktop;
});

describe('createWebPlatform desktop detection', () => {
  test('exposes desktop capability and uses same-origin browser transport in Electron', () => {
    const desktop = createFakeDesktopCapability();
    // SAFETY: test injects a mock Electron preload bridge onto `window`.
    (window as { funnyDesktop?: DesktopCapability }).funnyDesktop = desktop;

    const platform = createWebPlatform({
      window,
      document,
      fetch: window.fetch.bind(window),
      showToast: noopToast,
    });

    expect(platform.desktop).toBe(desktop);
    expect(platform.transport.environment.hostMode).toBe('browser');

    const policy = createEndpointPolicy(platform.transport.environment);
    expect(policy.apiBase).toBe('/api');
    expect(policy.realtimeOrigin).toBe(window.location.origin);
  });

  test('omits desktop capability in a regular browser', () => {
    const platform = createWebPlatform({
      window,
      document,
      fetch: window.fetch.bind(window),
      showToast: noopToast,
    });

    expect(platform.desktop).toBeUndefined();
    expect(platform.transport.environment.hostMode).toBe('browser');
  });
});
