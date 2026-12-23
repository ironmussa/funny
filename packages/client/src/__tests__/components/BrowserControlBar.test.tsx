import { beforeEach, describe, expect, test, vi } from 'bun:test';

import type { DesktopCapability } from '@funny/client-core';
import { act, fireEvent, screen } from '@testing-library/react';

import { BrowserControlBar } from '@/components/browser-panel/BrowserControlBar';
import { clientComposition } from '@/platform/client-composition';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useBrowserZoomStore } from '@/stores/browser-zoom-store';
import { useStreamQualityStore } from '@/stores/stream-quality-store';

import { renderWithProviders as render } from '../helpers/render';

const setUserControl = vi.fn(async () => {});
const answerDialog = vi.fn(async () => {});
const setAudioMuted = vi.fn(async () => {});
const endBrowserSession = vi.fn(async () => {});
const resizeViewport = vi.fn(async () => {});

describe('BrowserControlBar', () => {
  beforeEach(() => {
    useBrowserPanelStore.getState().reset();
    setUserControl.mockClear();
    answerDialog.mockClear();
    setAudioMuted.mockClear();
    endBrowserSession.mockClear();
    resizeViewport.mockClear();
    useBrowserPanelStore.setState({
      setUserControl,
      answerDialog,
      setAudioMuted,
      endBrowserSession,
      resizeViewport,
    });
  });

  test('audio starts off; the toggle turns it on, then off', () => {
    useBrowserPanelStore.setState({ sessionId: 'thread:t1', sessionThreadId: 't1' });
    const { rerender } = render(<BrowserControlBar />);
    const toggle = screen.getByTestId('browser-panel-audio-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(setAudioMuted).toHaveBeenCalledWith(false);

    act(() => useBrowserPanelStore.setState({ audioMuted: false }));
    rerender(<BrowserControlBar />);
    fireEvent.click(screen.getByTestId('browser-panel-audio-toggle'));
    expect(setAudioMuted).toHaveBeenLastCalledWith(true);
  });

  test('the zoom buttons enlarge the page and the percentage fits it again', () => {
    useBrowserZoomStore.getState().resetZoom();
    useBrowserPanelStore.setState({ sessionId: 'thread:t1', sessionThreadId: 't1' });
    render(<BrowserControlBar />);
    const out = screen.getByTestId('browser-panel-zoom-out');
    const percent = screen.getByTestId('browser-panel-zoom-reset');
    expect(percent).toHaveTextContent('100%');
    expect(out).toBeDisabled();

    fireEvent.click(screen.getByTestId('browser-panel-zoom-in'));
    expect(percent).toHaveTextContent('125%');
    fireEvent.click(out);
    expect(percent).toHaveTextContent('100%');

    for (let i = 0; i < 10; i++) fireEvent.click(screen.getByTestId('browser-panel-zoom-in'));
    expect(percent).toHaveTextContent('500%');
    expect(screen.getByTestId('browser-panel-zoom-in')).toBeDisabled();
    fireEvent.click(percent);
    expect(percent).toHaveTextContent('100%');
  });

  test('Stop closes the session for good, also a panel-owned one', () => {
    useBrowserPanelStore.setState({ sessionId: 'bp-1', sessionThreadId: null });
    render(<BrowserControlBar />);
    fireEvent.click(screen.getByTestId('browser-panel-stop'));
    expect(endBrowserSession).toHaveBeenCalled();
  });

  test('renders nothing while a thread session is only being probed', () => {
    // Switching threads attaches to the new thread's session, which may not
    // exist: the controls must not flash before the runner answers.
    useBrowserPanelStore.setState({
      sessionId: 'thread:t1',
      sessionThreadId: 't1',
      sessionStatus: 'attaching',
    });
    const { container } = render(<BrowserControlBar />);
    expect(container).toBeEmptyDOMElement();
    act(() => useBrowserPanelStore.setState({ sessionStatus: 'ready' }));
    expect(screen.getByTestId('browser-panel-control-bar')).toBeInTheDocument();
  });

  test("the agent's take-over request shows its reason; Dismiss answers it", () => {
    useBrowserPanelStore.setState({
      sessionId: 'thread:t1',
      sessionThreadId: 't1',
      takeoverRequest: 'Log in to GitHub',
    });
    render(<BrowserControlBar />);
    const banner = screen.getByTestId('browser-panel-takeover-request');
    expect(banner).toHaveTextContent('The agent asks you: Log in to GitHub');
    expect(banner).toHaveTextContent('Click the page to take it');
    fireEvent.click(screen.getByTestId('browser-panel-takeover-dismiss'));
    expect(setUserControl).toHaveBeenCalledWith(false);

    act(() => useBrowserPanelStore.setState({ controller: 'user' }));
    expect(screen.getByTestId('browser-panel-takeover-request')).toHaveTextContent(
      'Hand the page back',
    );
    expect(screen.queryByTestId('browser-panel-takeover-dismiss')).toBeNull();

    // While the user drives, the X hides the note without handing the page back.
    fireEvent.click(screen.getByTestId('browser-panel-takeover-hide'));
    expect(screen.queryByTestId('browser-panel-takeover-request')).toBeNull();
    expect(useBrowserPanelStore.getState().controller).toBe('user');
  });

  test('renders nothing without a session', () => {
    const { container } = render(<BrowserControlBar />);
    expect(container).toBeEmptyDOMElement();
  });

  test('there is no Take over button: the user takes the page by clicking it', () => {
    useBrowserPanelStore.setState({ sessionId: 'thread:t1', sessionThreadId: 't1' });
    render(<BrowserControlBar />);
    expect(screen.getByTestId('browser-panel-controller')).toHaveTextContent('Agent controls');
    expect(screen.queryByTestId('browser-panel-take-over')).toBeNull();
    expect(screen.queryByTestId('browser-panel-hand-back')).toBeNull();
  });

  test('while the user controls, the button hands control back', () => {
    useBrowserPanelStore.setState({
      sessionId: 'thread:t1',
      sessionThreadId: 't1',
      controller: 'user',
    });
    render(<BrowserControlBar />);
    expect(screen.getByTestId('browser-panel-controller')).toHaveTextContent('You control');
    fireEvent.click(screen.getByTestId('browser-panel-hand-back'));
    expect(setUserControl).toHaveBeenCalledWith(false);
  });

  test('a prompt dialog is answered with the typed text', () => {
    useBrowserPanelStore.setState({
      sessionId: 'thread:t1',
      sessionThreadId: 't1',
      dialog: { type: 'prompt', message: 'Your name?', defaultValue: 'x' },
    });
    render(<BrowserControlBar />);
    expect(screen.getByTestId('browser-panel-dialog')).toHaveTextContent('Your name?');
    fireEvent.change(screen.getByTestId('browser-panel-dialog-input'), {
      target: { value: 'Ada' },
    });
    fireEvent.click(screen.getByTestId('browser-panel-dialog-accept'));
    expect(answerDialog).toHaveBeenCalledWith(true, 'Ada');
  });

  test('a confirm dialog can be dismissed; an alert only has OK', () => {
    useBrowserPanelStore.setState({
      sessionId: 'thread:t1',
      sessionThreadId: 't1',
      dialog: { type: 'confirm', message: 'Leave?' },
    });
    const { unmount } = render(<BrowserControlBar />);
    fireEvent.click(screen.getByTestId('browser-panel-dialog-dismiss'));
    expect(answerDialog).toHaveBeenCalledWith(false);
    unmount();

    useBrowserPanelStore.setState({ dialog: { type: 'alert', message: 'Saved' } });
    render(<BrowserControlBar />);
    expect(screen.queryByTestId('browser-panel-dialog-dismiss')).toBeNull();
    fireEvent.click(screen.getByTestId('browser-panel-dialog-accept'));
    expect(answerDialog).toHaveBeenLastCalledWith(true, undefined);
  });

  test('the viewport menu offers DevTools device presets and marks the current size', async () => {
    useBrowserPanelStore.setState({ sessionId: 'thread:t1', sessionThreadId: 't1' });
    const { rerender } = render(<BrowserControlBar />);
    const openMenu = () =>
      act(async () => {
        fireEvent.click(screen.getByTestId('browser-panel-viewport-menu'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

    await openMenu();
    expect(screen.getByTestId('browser-panel-viewport-full-hd')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // A streamed page has no "fit panel": its size is the page's.
    expect(screen.queryByTestId('browser-panel-viewport-fit-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('browser-panel-viewport-iphone-se'));
    expect(resizeViewport).toHaveBeenCalledWith(375, 667);

    act(() => useBrowserPanelStore.setState({ viewport: { width: 375, height: 667 } }));
    rerender(<BrowserControlBar />);
    await openMenu();
    expect(screen.getByTestId('browser-panel-viewport-iphone-se')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    fireEvent.click(screen.getByTestId('browser-panel-viewport-ipad-air'));
    expect(resizeViewport).toHaveBeenLastCalledWith(820, 1180);

    await openMenu();
    fireEvent.click(screen.getByTestId('browser-panel-viewport-macbook-air'));
    expect(resizeViewport).toHaveBeenLastCalledWith(1440, 900);
  });

  test('its own menu picks the image quality, Auto by default, and remembers it', async () => {
    localStorage.removeItem('browser_panel_stream_quality');
    useStreamQualityStore.setState({
      quality: { browser: 'auto', desktop: 'auto', device: 'auto' },
    });
    useBrowserPanelStore.setState({ sessionId: 'thread:t1', sessionThreadId: 't1' });
    render(<BrowserControlBar />);
    const openMenu = () =>
      act(async () => {
        fireEvent.click(screen.getByTestId('browser-panel-stream-quality-menu'));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

    await openMenu();
    expect(screen.getByTestId('browser-panel-stream-quality-auto')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    fireEvent.click(screen.getByTestId('browser-panel-stream-quality-saver'));
    // The browser's choice only: the desktop's and the device's are their own.
    expect(useStreamQualityStore.getState().quality).toEqual({
      browser: 'saver',
      desktop: 'auto',
      device: 'auto',
    });
    expect(localStorage.getItem('browser_panel_stream_quality')).toBe('saver');

    await openMenu();
    expect(screen.getByTestId('browser-panel-stream-quality-saver')).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  // Regression: in the embedded browser a device size did nothing (the tab
  // always took the panel's size), and the image quality of a stream it does
  // not have was offered.
  test('an embedded tab shown here picks a device size for its placement, without image quality', async () => {
    const settings = {
      serverMode: 'local' as const,
      remoteServerUrl: null,
      localServerPort: 3001,
      startLocalRunner: true,
      embeddedBrowserEnabled: true,
    };
    const desktop: DesktopCapability = {
      instanceId: 'inst-1',
      settings: { get: async () => settings, update: async () => ({ ok: true, settings }) },
      browser: { setBounds: async () => {}, captureStill: async () => null },
    };
    clientComposition.platform.desktop = desktop;
    try {
      useBrowserPanelStore.setState({
        sessionId: 'thread:t1',
        sessionThreadId: 't1',
        sessionHost: 'embedded',
        sessionDesktopInstanceId: 'inst-1',
        sessionTargetId: 'TAB_1',
      });
      render(<BrowserControlBar />);
      expect(screen.queryByTestId('browser-panel-stream-quality-menu')).toBeNull();
      const openMenu = () =>
        act(async () => {
          fireEvent.click(screen.getByTestId('browser-panel-viewport-menu'));
          await new Promise((resolve) => setTimeout(resolve, 0));
        });

      await openMenu();
      expect(screen.getByTestId('browser-panel-viewport-fit-panel')).toHaveAttribute(
        'aria-checked',
        'true',
      );
      fireEvent.click(screen.getByTestId('browser-panel-viewport-iphone-se'));
      expect(useBrowserPanelStore.getState().nativeDevice).toEqual({ width: 375, height: 667 });
      expect(resizeViewport).not.toHaveBeenCalled();

      // A desktop resolution shows scaled down to fit, like a phone.
      await openMenu();
      fireEvent.click(screen.getByTestId('browser-panel-viewport-qhd'));
      expect(useBrowserPanelStore.getState().nativeDevice).toEqual({ width: 2560, height: 1440 });

      await openMenu();
      fireEvent.click(screen.getByTestId('browser-panel-viewport-fit-panel'));
      expect(useBrowserPanelStore.getState().nativeDevice).toBeNull();
    } finally {
      delete clientComposition.platform.desktop;
    }
  });
});
