/**
 * The live view of the user's screen starts only when the user asks for it:
 * the agent acts through the accessibility tree, so the panel opens on the
 * capture after each action and sends no video until the user starts it.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const desktopStream = vi.fn(() => okAsync({ state: 'starting' }));
mock.module('@/lib/api/system', () => ({ systemApi: { desktopStream } }));
mock.module('@/data/profile/hooks', () => ({
  useProfile: () => ({ desktopToolsEnabled: true, desktopFramesEnabled: true }),
}));

import { useDesktopStream } from '@/hooks/use-desktop-stream';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useStreamQualityStore } from '@/stores/stream-quality-store';

describe('useDesktopStream', () => {
  beforeEach(() => {
    desktopStream.mockClear();
    useDesktopPanelStore.setState({ streamSource: 'screen' });
    useStreamQualityStore.setState({
      quality: { browser: 'auto', desktop: 'auto', device: 'auto' },
    });
  });

  test('opens with the live view off and starts it only when asked', () => {
    const { result, unmount } = renderHook(() => useDesktopStream());
    expect(result.current.allowed).toBe(true);
    expect(result.current.paused).toBe(true);
    expect(desktopStream).not.toHaveBeenCalled();

    act(() => result.current.setPaused(false));
    expect(desktopStream).toHaveBeenCalledWith('start', {
      video: expect.any(Boolean),
      quality: 'auto',
      source: 'screen',
      pick: false,
    });

    unmount();
    expect(desktopStream).toHaveBeenLastCalledWith('stop');
  });

  test('another quality is sent at once to a running stream, and kept for the next start', () => {
    const { result, unmount } = renderHook(() => useDesktopStream());
    // Stopped: choosing a quality sends nothing.
    act(() => useStreamQualityStore.getState().setQuality('desktop', 'saver'));
    expect(desktopStream).not.toHaveBeenCalled();

    act(() => result.current.setPaused(false));
    expect(desktopStream).toHaveBeenLastCalledWith(
      'start',
      expect.objectContaining({ quality: 'saver' }),
    );
    const calls = desktopStream.mock.calls.length;
    act(() => useStreamQualityStore.getState().setQuality('desktop', 'high'));
    expect(desktopStream.mock.calls.length).toBe(calls + 1);
    expect(desktopStream).toHaveBeenLastCalledWith(
      'start',
      expect.objectContaining({ quality: 'high' }),
    );
    // The browser's quality is its own: the desktop stream is not asked again.
    act(() => useStreamQualityStore.getState().setQuality('browser', 'saver'));
    expect(desktopStream.mock.calls.length).toBe(calls + 1);
    unmount();
  });

  test('switching to one window restarts a running stream, and pick asks for another', () => {
    const { result, unmount } = renderHook(() => useDesktopStream());
    // Stopped: choosing the source sends nothing.
    act(() => result.current.setSource('window'));
    expect(desktopStream).not.toHaveBeenCalled();
    act(() => result.current.pickWindow());
    expect(desktopStream).not.toHaveBeenCalled();

    act(() => result.current.setPaused(false));
    expect(desktopStream).toHaveBeenLastCalledWith(
      'start',
      expect.objectContaining({ source: 'window', pick: false }),
    );

    act(() => result.current.setSource('screen'));
    expect(desktopStream).toHaveBeenLastCalledWith(
      'start',
      expect.objectContaining({ source: 'screen' }),
    );
    // The whole screen has no window to pick.
    const calls = desktopStream.mock.calls.length;
    act(() => result.current.pickWindow());
    expect(desktopStream.mock.calls.length).toBe(calls);

    act(() => result.current.setSource('window'));
    act(() => result.current.pickWindow());
    expect(desktopStream).toHaveBeenLastCalledWith(
      'start',
      expect.objectContaining({ source: 'window', pick: true }),
    );
    unmount();
  });
});
