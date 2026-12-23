import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

import { displaySizeOf, useStreamSettings } from '@/components/browser-panel/use-stream-settings';
import { browserSessionClient } from '@/lib/browser-session-client';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useStreamQualityStore } from '@/stores/stream-quality-store';

describe('displaySizeOf', () => {
  test('is the CSS size in device pixels', () => {
    expect(displaySizeOf({ width: 450.4, height: 253 }, 2)).toEqual({ width: 901, height: 506 });
  });

  test('keeps its shape within what the runner accepts', () => {
    expect(displaySizeOf({ width: 16_000, height: 9_000 }, 2)).toEqual({
      width: 16_384,
      height: 9_216,
    });
  });

  test('is null for a canvas that is not laid out', () => {
    expect(displaySizeOf({ width: 0, height: 0 }, 1)).toBeNull();
  });
});

describe('useStreamSettings', () => {
  const RealResizeObserver = globalThis.ResizeObserver;
  let resize: (() => void) | null = null;
  let rect = { width: 800, height: 450 };
  let input: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resize = null;
    rect = { width: 800, height: 450 };
    globalThis.ResizeObserver = class FakeResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resize = () => cb([], this);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    input = vi.spyOn(browserSessionClient, 'input').mockImplementation(() => {});
    useBrowserPanelStore.setState({ sessionId: 'thread:t1' });
    useStreamQualityStore.setState({
      quality: { browser: 'auto', desktop: 'auto', device: 'auto' },
    });
  });

  afterEach(() => {
    globalThis.ResizeObserver = RealResizeObserver;
    input.mockRestore();
    useBrowserPanelStore.getState().reset();
  });

  function renderWithCanvas() {
    const canvas = document.createElement('canvas');
    // SAFETY: the hook reads only width and height of the rect.
    canvas.getBoundingClientRect = () => ({ ...rect }) as DOMRect;
    return renderHook(() => useStreamSettings({ current: canvas }));
  }

  test('sends the quality and the panel size, then again once a resize settles', async () => {
    renderWithCanvas();
    expect(input).toHaveBeenLastCalledWith('thread:t1', {
      kind: 'stream',
      streamQuality: 'auto',
      displayWidth: 800 * (window.devicePixelRatio || 1),
      displayHeight: 450 * (window.devicePixelRatio || 1),
    });

    rect = { width: 600, height: 400 };
    resize?.();
    resize?.();
    // Nothing until the panel stops resizing, then one message.
    expect(input).toHaveBeenCalledTimes(1);
    await act(() => new Promise((r) => setTimeout(r, 350)));
    expect(input).toHaveBeenCalledTimes(2);
    expect(input).toHaveBeenLastCalledWith(
      'thread:t1',
      expect.objectContaining({ displayWidth: 600 * (window.devicePixelRatio || 1) }),
    );
  });

  test('a new quality is sent at once; an unchanged size is not sent again', async () => {
    renderWithCanvas();
    act(() => useStreamQualityStore.getState().setQuality('browser', 'high'));
    expect(input).toHaveBeenLastCalledWith(
      'thread:t1',
      expect.objectContaining({ streamQuality: 'high' }),
    );
    const calls = input.mock.calls.length;
    resize?.();
    await act(() => new Promise((r) => setTimeout(r, 350)));
    expect(input).toHaveBeenCalledTimes(calls);
  });

  test('sends nothing without a session', () => {
    useBrowserPanelStore.setState({ sessionId: null });
    renderWithCanvas();
    expect(input).not.toHaveBeenCalled();
  });
});
