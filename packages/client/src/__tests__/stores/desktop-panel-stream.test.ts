import { beforeEach, describe, expect, test, vi } from 'bun:test';

import { useDesktopPanelStore } from '@/stores/desktop-panel-store';

const revoked: string[] = [];

beforeEach(() => {
  revoked.length = 0;
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((src: string) => void revoked.push(src));
  useDesktopPanelStore.setState({ stream: { state: 'stopped', frame: null, video: null } });
});

const frame = (seq: number) => ({ src: `blob:${seq}`, seq, width: 960, height: 600, at: seq });

describe('desktop panel: live stream', () => {
  test('a newer frame replaces the shown one and frees it', () => {
    const store = useDesktopPanelStore.getState();
    store.applyStreamFrame(frame(1));
    store.applyStreamFrame(frame(2));
    const { stream } = useDesktopPanelStore.getState();
    expect(stream.state).toBe('live');
    expect(stream.frame?.src).toBe('blob:2');
    expect(revoked).toEqual(['blob:1']);
  });

  test('a late frame never replaces a newer one', () => {
    const store = useDesktopPanelStore.getState();
    store.applyStreamFrame(frame(5));
    store.applyStreamFrame(frame(4));
    expect(useDesktopPanelStore.getState().stream.frame?.src).toBe('blob:5');
    expect(revoked).toEqual(['blob:4']);
  });

  test('stopping clears the screen and keeps the reason', () => {
    const store = useDesktopPanelStore.getState();
    store.applyStreamFrame(frame(1));
    store.applyStreamState('stopped', 'screen sharing was refused on the desktop');
    const { stream } = useDesktopPanelStore.getState();
    expect(stream).toEqual({
      state: 'stopped',
      reason: 'screen sharing was refused on the desktop',
      frame: null,
      video: null,
    });
    expect(revoked).toEqual(['blob:1']);
  });

  test('a video stream replaces the JPEG frame, and stopping clears it', () => {
    const store = useDesktopPanelStore.getState();
    store.applyStreamFrame(frame(1));
    store.applyStreamVideo({ width: 1280, height: 800 });
    expect(useDesktopPanelStore.getState().stream).toEqual({
      state: 'live',
      frame: null,
      video: { width: 1280, height: 800 },
    });
    expect(revoked).toEqual(['blob:1']);
    // The same size again changes nothing (no re-render per decoded frame).
    const before = useDesktopPanelStore.getState().stream;
    store.applyStreamVideo({ width: 1280, height: 800 });
    expect(useDesktopPanelStore.getState().stream).toBe(before);
    store.applyStreamState('stopped');
    expect(useDesktopPanelStore.getState().stream.video).toBeNull();
  });
});
