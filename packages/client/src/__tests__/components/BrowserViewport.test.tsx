import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  mock,
  setDefaultTimeout,
} from 'bun:test';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const mocks = (() => ({ input: vi.fn(), heartbeat: vi.fn() }))();
mock.module('@/lib/browser-session-client', () => ({ browserSessionClient: mocks }));
mock.module('@/components/browser-panel/BrowserSessionCanvas', () => ({
  BrowserSessionCanvas: () => <canvas />,
}));
mock.module('@/components/browser-panel/tools/PinTool', () => ({ PinTool: () => null }));
mock.module('@/components/browser-panel/tools/RegionTool', () => ({ RegionTool: () => null }));
mock.module('@/components/browser-panel/tools/DrawTool', () => ({
  DrawTool: () => <canvas data-testid="draft-canvas" />,
}));
mock.module('@/components/browser-panel/TestIdOverlay', () => ({ TestIdOverlay: () => null }));
mock.module('@/components/browser-panel/InspectOverlay', () => ({ InspectOverlay: () => null }));

import { BrowserViewport } from '@/components/browser-panel/BrowserViewport';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useBrowserZoomStore } from '@/stores/browser-zoom-store';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

describe('browser viewport control and annotations', () => {
  beforeEach(() => {
    useBrowserPanelStore.getState().reset();
    useBrowserPanelStore.setState({
      sessionId: 'thread:t1',
      sessionThreadId: 't1',
      sessionStatus: 'ready',
    });
    mocks.input.mockClear();
  });
  afterEach(() => {
    cleanup();
    useBrowserZoomStore.getState().resetZoom();
  });

  test('under agent control, hovering and scrolling change nothing; a click takes control', () => {
    render(<BrowserViewport />);
    const viewport = screen.getByTestId('browser-panel-overlay');
    fireEvent.mouseMove(viewport);
    fireEvent.wheel(viewport, { deltaY: 100 });
    fireEvent.keyDown(viewport, { key: 'a' });
    expect(mocks.input).not.toHaveBeenCalled();
    expect(useBrowserPanelStore.getState().controller).toBe('agent');

    fireEvent.mouseDown(viewport);
    expect(useBrowserPanelStore.getState().controller).toBe('user');
    expect(mocks.input).toHaveBeenCalledWith(
      'thread:t1',
      expect.objectContaining({ kind: 'mouseDown' }),
    );
  });

  test('hiding annotations allows browsing under user control', () => {
    render(<BrowserViewport />);
    const viewport = screen.getByTestId('browser-panel-overlay');
    act(() => {
      useBrowserPanelStore.getState().setSessionController('thread:t1', 'user');
      useBrowserPanelStore.setState({ overlaysVisible: false });
    });
    expect(viewport).not.toHaveClass('invisible');
    expect(viewport).toHaveClass('pointer-events-auto');
    fireEvent.mouseDown(viewport);
    fireEvent.keyDown(viewport, { key: 'a' });
    expect(mocks.input).toHaveBeenCalledWith(
      'thread:t1',
      expect.objectContaining({ kind: 'mouseDown' }),
    );
    expect(mocks.input).toHaveBeenCalledWith(
      'thread:t1',
      expect.objectContaining({ kind: 'keyDown', key: 'a' }),
    );
  });

  test('keeps the drawing canvas mounted when handing back and taking control again', () => {
    useBrowserPanelStore.setState({ controller: 'user' });
    render(<BrowserViewport />);
    const canvas = screen.getByTestId('draft-canvas');
    expect(canvas.parentElement).toHaveClass('visible');
    act(() => useBrowserPanelStore.getState().setSessionController('thread:t1', 'agent'));
    expect(screen.getByTestId('draft-canvas')).toBe(canvas);
    expect(canvas.parentElement).toHaveClass('invisible');
    act(() => useBrowserPanelStore.getState().setSessionController('thread:t1', 'user'));
    expect(screen.getByTestId('draft-canvas')).toBe(canvas);
    expect(canvas.parentElement).toHaveClass('visible');
  });

  test('Ctrl + wheel zooms the picture and never reaches the page', () => {
    useBrowserPanelStore.setState({ controller: 'user' });
    render(<BrowserViewport />);
    const page = screen.getByTestId('browser-panel-overlay');
    expect(fireEvent.wheel(page, { deltaY: -300, ctrlKey: true })).toBe(false);
    expect(useBrowserZoomStore.getState().zoom).toBeCloseTo(2);
    expect(screen.getByTestId('browser-panel-scroller')).toHaveClass('overflow-auto');
    expect(mocks.input).not.toHaveBeenCalled();
  });

  test('a plain wheel scrolls the page under user control, and the zoomed picture otherwise', () => {
    render(<BrowserViewport />);
    const page = screen.getByTestId('browser-panel-overlay');
    act(() => useBrowserZoomStore.getState().zoomBy(2));
    // Not prevented: the panel scrolls, and the agent's page does not.
    expect(fireEvent.wheel(page, { deltaY: 100 })).toBe(true);
    expect(mocks.input).not.toHaveBeenCalled();

    act(() => useBrowserPanelStore.getState().setSessionController('thread:t1', 'user'));
    expect(fireEvent.wheel(page, { deltaY: 100 })).toBe(false);
    expect(mocks.input).toHaveBeenCalledWith(
      'thread:t1',
      expect.objectContaining({ kind: 'wheel', deltaY: 100 }),
    );
  });

  test('draws no agent pointer of its own: the page draws it (openspec agent-browser-engine, D13)', () => {
    render(<BrowserViewport />);
    expect(screen.queryByTestId('browser-agent-pointer')).not.toBeInTheDocument();
  });
});
