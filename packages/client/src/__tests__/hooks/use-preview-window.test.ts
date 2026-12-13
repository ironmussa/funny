import { afterEach, describe, expect, test } from 'bun:test';

import type { DesktopCapability } from '@funny/client-core';
import { renderHook } from '@testing-library/react';

import { usePreviewWindow } from '@/hooks/use-preview-window';
import { clientComposition } from '@/platform/client-composition';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

const fakeDesktop: DesktopCapability = {
  instanceId: 'inst-preview',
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

afterEach(() => {
  delete clientComposition.platform.desktop;
  useBrowserPanelStore.setState({ open: false, url: '' });
});

describe('usePreviewWindow', () => {
  test('opens dev-server preview in the Browser Panel inside the desktop app', async () => {
    clientComposition.platform.desktop = fakeDesktop;
    const openedUrls: string[] = [];
    const origOpen = useBrowserPanelStore.getState().openBrowserSession;
    useBrowserPanelStore.setState({
      open: false,
      url: '',
      openBrowserSession: async (url: string) => {
        openedUrls.push(url);
      },
    });

    try {
      const { result } = renderHook(() => usePreviewWindow());
      await result.current.openPreview({
        commandId: 'cmd-1',
        projectId: 'proj-1',
        port: 5173,
        commandLabel: 'dev',
      });

      expect(useBrowserPanelStore.getState().open).toBe(true);
      expect(useBrowserPanelStore.getState().url).toBe('http://localhost:5173');
      expect(openedUrls).toEqual(['http://localhost:5173']);
    } finally {
      useBrowserPanelStore.setState({ openBrowserSession: origOpen });
    }
  });
});
