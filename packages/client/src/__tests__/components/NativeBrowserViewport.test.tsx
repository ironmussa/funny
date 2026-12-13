import { afterEach, describe, expect, test } from 'bun:test';

import type { DesktopCapability } from '@funny/client-core';
import { act, cleanup, render, waitFor } from '@testing-library/react';

import { BrowserViewport } from '@/components/browser-panel/BrowserViewport';
import { useBrowserOverlayRegistry } from '@/lib/browser-overlay-registry';
import { clientComposition } from '@/platform/client-composition';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

interface BoundsCall {
  targetId: string;
  rect: { x: number; y: number; width: number; height: number } | null;
}

function makeFakeDesktop(instanceId: string) {
  const boundsCalls: BoundsCall[] = [];
  const captureCalls: string[] = [];

  const desktop: DesktopCapability = {
    instanceId,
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
      setBounds: async (targetId, rect) => {
        boundsCalls.push({ targetId, rect });
      },
      captureStill: async (targetId) => {
        captureCalls.push(targetId);
        return `data:image/png;base64,STILL_${targetId}`;
      },
    },
  };

  return { desktop, boundsCalls, captureCalls };
}

afterEach(() => {
  cleanup();
  delete clientComposition.platform.desktop;
  useBrowserOverlayRegistry.getState().reset();
  useBrowserPanelStore.setState({
    open: false,
    sessionId: null,
    sessionStatus: 'idle',
    sessionHost: null,
    sessionDesktopInstanceId: null,
    sessionTargetId: null,
    preferStreamed: false,
    tool: 'browse',
    inspectActive: false,
    showTestIds: false,
  });
});

describe('BrowserViewport native embedded presentation and overlays', () => {
  test('renders native placeholder when hosting desktop matches session instanceId, and freezes on overlay cover', async () => {
    const { desktop, boundsCalls, captureCalls } = makeFakeDesktop('inst-host-1');
    clientComposition.platform.desktop = desktop;

    useBrowserPanelStore.setState({
      open: true,
      sessionId: 'thread:t1',
      sessionStatus: 'ready',
      sessionHost: 'embedded',
      sessionDesktopInstanceId: 'inst-host-1',
      sessionTargetId: 'TAB_42',
      preferStreamed: false,
      tool: 'browse',
    });

    const { getByTestId, queryByTestId } = render(<BrowserViewport />);
    const placeholder = getByTestId('browser-panel-native-placeholder');
    expect(placeholder.getAttribute('data-native-covered')).toBe('false');

    // Opening a portal overlay triggers captureStill + setBounds(null) and shows the frozen still image.
    act(() => {
      useBrowserOverlayRegistry.getState().addCover('menu-1');
    });

    await waitFor(() => {
      expect(captureCalls).toContain('TAB_42');
      expect(getByTestId('browser-panel-native-still').getAttribute('src')).toBe(
        'data:image/png;base64,STILL_TAB_42',
      );
      expect(boundsCalls.some((c) => c.targetId === 'TAB_42' && c.rect === null)).toBe(true);
    });

    // Closing the portal removes the still image and restores the live view.
    act(() => {
      useBrowserOverlayRegistry.getState().removeCover('menu-1');
    });

    await waitFor(() => {
      expect(queryByTestId('browser-panel-native-still')).toBeNull();
      expect(placeholder.getAttribute('data-native-covered')).toBe('false');
    });

    // Switching to Pin tool also freezes the native view so annotations draw above it.
    act(() => {
      useBrowserPanelStore.setState({ tool: 'pin' });
    });

    await waitFor(() => {
      expect(placeholder.getAttribute('data-native-covered')).toBe('true');
      expect(getByTestId('browser-panel-native-still')).toBeDefined();
    });
  });

  test('falls back to streamed canvas when viewer is another desktop instance, web browser, or preferStreamed is true', () => {
    const { desktop } = makeFakeDesktop('inst-other');
    clientComposition.platform.desktop = desktop;

    useBrowserPanelStore.setState({
      open: true,
      sessionId: 'thread:t1',
      sessionStatus: 'ready',
      sessionHost: 'embedded',
      sessionDesktopInstanceId: 'inst-host-1',
      sessionTargetId: 'TAB_42',
      preferStreamed: false,
    });

    const { queryByTestId, rerender } = render(<BrowserViewport />);
    expect(queryByTestId('browser-panel-native-placeholder')).toBeNull();

    // Matching instance with preferStreamed=true also uses streamed canvas.
    useBrowserPanelStore.setState({
      sessionDesktopInstanceId: 'inst-other',
      preferStreamed: true,
    });
    rerender(<BrowserViewport />);
    expect(queryByTestId('browser-panel-native-placeholder')).toBeNull();
  });
});
