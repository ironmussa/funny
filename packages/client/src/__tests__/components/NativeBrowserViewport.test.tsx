import { afterEach, describe, expect, spyOn, test } from 'bun:test';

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
  const zoomCalls: number[] = [];
  const captureCalls: string[] = [];
  const userInputListeners = new Set<(targetId: string) => void>();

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
      setZoom: async (_targetId, factor) => {
        zoomCalls.push(factor);
      },
      captureStill: async (targetId) => {
        captureCalls.push(targetId);
        return `data:image/png;base64,STILL_${targetId}`;
      },
      onUserInput: (listener) => {
        userInputListeners.add(listener);
        return () => userInputListeners.delete(listener);
      },
    },
  };

  const userInput = (targetId: string) => userInputListeners.forEach((l) => l(targetId));
  return { desktop, boundsCalls, zoomCalls, captureCalls, userInput, userInputListeners };
}

const originalSetUserControl = useBrowserPanelStore.getState().setUserControl;

afterEach(() => {
  cleanup();
  useBrowserPanelStore.setState({ setUserControl: originalSetUserControl, controller: 'agent' });
  delete clientComposition.platform.desktop;
  useBrowserOverlayRegistry.getState().reset();
  useBrowserPanelStore.setState({
    open: false,
    sessionId: null,
    sessionStatus: 'idle',
    sessionHost: null,
    sessionDesktopInstanceId: null,
    sessionTargetId: null,
    tool: 'browse',
    inspectActive: false,
    showTestIds: false,
    nativeDevice: null,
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

  test("the user's input in the native view takes the page from the agent", () => {
    const { desktop, userInput, userInputListeners } = makeFakeDesktop('inst-host-1');
    clientComposition.platform.desktop = desktop;
    const taken: boolean[] = [];
    useBrowserPanelStore.setState({
      open: true,
      sessionId: 'thread:t1',
      sessionStatus: 'ready',
      sessionHost: 'embedded',
      sessionDesktopInstanceId: 'inst-host-1',
      sessionTargetId: 'TAB_42',
      controller: 'agent',
      setUserControl: async (userControls) => {
        taken.push(userControls);
      },
    });

    const { unmount } = render(<BrowserViewport />);
    // Another tab's input is not this page's.
    userInput('TAB_7');
    expect(taken).toEqual([]);
    userInput('TAB_42');
    expect(taken).toEqual([true]);
    // Already the user's: nothing more to send.
    useBrowserPanelStore.setState({ controller: 'user' });
    userInput('TAB_42');
    expect(taken).toEqual([true]);
    unmount();
    expect(userInputListeners.size).toBe(0);
  });

  test('a device size places the tab centered and scaled down to fit; Desktop fills the panel again', async () => {
    const { desktop, boundsCalls, zoomCalls } = makeFakeDesktop('inst-host-1');
    clientComposition.platform.desktop = desktop;
    const rect = spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 590 }),
    );
    try {
      useBrowserPanelStore.setState({
        open: true,
        sessionId: 'thread:t1',
        sessionStatus: 'ready',
        sessionHost: 'embedded',
        sessionDesktopInstanceId: 'inst-host-1',
        sessionTargetId: 'TAB_42',
        resizeViewport: async () => {},
        nativeDevice: { width: 820, height: 1180 },
      });
      render(<BrowserViewport />);
      // 590 / 1180 = 0.5: the tablet shows at half size, centered, its page at 820 CSS px.
      await waitFor(() => expect(zoomCalls.at(-1)).toBe(0.5));
      expect(boundsCalls.at(-1)?.rect).toEqual({ x: 195, y: 0, width: 410, height: 590 });

      act(() => useBrowserPanelStore.setState({ nativeDevice: null }));
      await waitFor(() => expect(zoomCalls.at(-1)).toBe(1));
      expect(boundsCalls.at(-1)?.rect).toEqual({ x: 0, y: 0, width: 800, height: 590 });
    } finally {
      rect.mockRestore();
    }
  });

  test('falls back to streamed canvas when viewer is another desktop instance', () => {
    const { desktop } = makeFakeDesktop('inst-other');
    clientComposition.platform.desktop = desktop;

    useBrowserPanelStore.setState({
      open: true,
      sessionId: 'thread:t1',
      sessionStatus: 'ready',
      sessionHost: 'embedded',
      sessionDesktopInstanceId: 'inst-host-1',
      sessionTargetId: 'TAB_42',
    });

    const { queryByTestId } = render(<BrowserViewport />);
    expect(queryByTestId('browser-panel-native-placeholder')).toBeNull();
  });
});
