import { beforeEach, describe, expect, test, vi } from 'bun:test';

import { isDesktopShown, useDesktopPanelStore } from '@/stores/desktop-panel-store';

const revoked: string[] = [];

beforeEach(() => {
  revoked.length = 0;
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((src: string) => void revoked.push(src));
  useDesktopPanelStore.setState({
    shownDesktop: '',
    stream: { state: 'stopped', frame: null, video: null },
    streamNotes: [],
    streamSource: 'screen',
    byThread: {},
  });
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

  test('the activity list notes the live view starting and stopping, once each', () => {
    const store = useDesktopPanelStore.getState();
    // Closing a panel whose live view never started notes nothing.
    store.applyStreamState('stopped');
    expect(useDesktopPanelStore.getState().streamNotes).toEqual([]);

    useDesktopPanelStore.setState({ streamSource: 'window' });
    store.applyStreamState('starting');
    store.applyStreamState('consent');
    store.applyStreamVideo({ width: 360, height: 500 });
    store.applyStreamVideo({ width: 360, height: 500 });
    store.applyStreamState('live');
    store.applyStreamState('stopped', 'Paused from the Desktop panel.');
    store.applyStreamState('stopped');

    const notes = useDesktopPanelStore.getState().streamNotes;
    expect(notes.map((n) => [n.kind, n.detail])).toEqual([
      ['live-started', 'window'],
      ['live-stopped', 'Paused from the Desktop panel.'],
    ]);
  });

  test('a stream that never went live still notes its stop, with why', () => {
    const store = useDesktopPanelStore.getState();
    store.applyStreamState('starting');
    store.applyStreamState('unavailable', 'This runner has no graphical session to stream.');
    expect(useDesktopPanelStore.getState().streamNotes.map((n) => n.kind)).toEqual([
      'live-stopped',
    ]);
  });

  test('each capture after an action is noted once in its thread, unavailable ones with why', () => {
    const store = useDesktopPanelStore.getState();
    store.applyFrame({ threadId: 't1', seq: 1, path: '/tmp/a.png', at: 10 });
    store.applyFrame({ threadId: 't1', seq: 1, path: '/tmp/a.png', at: 10 });
    store.applyFrame({ threadId: 't1', seq: 2, unavailable: 'consent refused', at: 20 });
    const notes = useDesktopPanelStore.getState().byThread.t1?.notes ?? [];
    expect(notes.map((n) => [n.kind, n.at, n.detail])).toEqual([
      ['captured', 10, undefined],
      ['capture-unavailable', 20, 'consent refused'],
    ]);
    expect(useDesktopPanelStore.getState().byThread.t2).toBeUndefined();
  });

  test('showing another desktop drops the picture and notes of the one before', () => {
    const store = useDesktopPanelStore.getState();
    store.applyStreamFrame(frame(1));
    store.showDesktop('t1');
    const state = useDesktopPanelStore.getState();
    expect(state.stream).toEqual({ state: 'stopped', frame: null, video: null });
    expect(state.streamNotes).toEqual([]);
    expect(revoked).toEqual(['blob:1']);
    expect([isDesktopShown('t1'), isDesktopShown('t2'), isDesktopShown(undefined)]).toEqual([
      true,
      false,
      false,
    ]);
    // The same desktop again keeps its live view.
    store.applyStreamFrame(frame(2));
    store.showDesktop('t1');
    expect(useDesktopPanelStore.getState().stream.frame?.src).toBe('blob:2');
  });

  test('an app of a sandbox does not move the live view of the user’s own desktop', () => {
    const action = {
      threadId: 't1',
      tool: 'act',
      label: 'click',
      app: 'electron',
      ok: true,
      at: 1,
    };
    useDesktopPanelStore.getState().applyAction({ ...action, seq: 1, sandbox: true });
    expect(useDesktopPanelStore.getState().streamSource).toBe('screen');
    useDesktopPanelStore.getState().applyAction({ ...action, seq: 2 });
    expect(useDesktopPanelStore.getState().streamSource).toBe('window');
  });
});
