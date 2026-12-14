import { beforeEach, describe, expect, test } from 'bun:test';

import { useDesktopPanelStore } from '@/stores/desktop-panel-store';

const action = (seq: number, threadId = 't1') => ({
  threadId,
  seq,
  tool: 'act',
  label: `click button "${seq}"`,
  ok: true,
  at: seq,
});

describe('desktop-panel-store', () => {
  beforeEach(() =>
    useDesktopPanelStore.setState({
      byThread: {},
      usedBy: {},
      streamSource: 'screen',
      streamApp: null,
    }),
  );

  test('keeps actions per thread, ordered and without duplicates', () => {
    const store = useDesktopPanelStore.getState();
    store.applyAction(action(2));
    store.applyAction(action(1));
    store.applyAction(action(2));
    store.applyAction(action(1, 't2'));
    const { byThread } = useDesktopPanelStore.getState();
    expect(byThread.t1?.actions.map((a) => a.seq)).toEqual([1, 2]);
    expect(byThread.t2?.actions).toHaveLength(1);
  });

  test('a late frame never replaces a newer one', () => {
    const store = useDesktopPanelStore.getState();
    store.applyFrame({ threadId: 't1', seq: 3, path: '/tmp/3.png', at: 3 });
    store.applyFrame({ threadId: 't1', seq: 2, path: '/tmp/2.png', at: 2 });
    expect(useDesktopPanelStore.getState().byThread.t1?.frame?.path).toBe('/tmp/3.png');
    store.applyFrame({ threadId: 't1', seq: 4, unavailable: 'denied', at: 4 });
    expect(useDesktopPanelStore.getState().byThread.t1?.frame?.unavailable).toBe('denied');
  });

  test('clearThread drops one thread', () => {
    const store = useDesktopPanelStore.getState();
    store.applyAction(action(1));
    store.applyAction(action(1, 't2'));
    store.clearThread('t1');
    expect(Object.keys(useDesktopPanelStore.getState().byThread)).toEqual(['t2']);
  });

  describe('threads that used the desktop', () => {
    const marked = () => Object.keys(useDesktopPanelStore.getState().usedBy).sort();

    test('an action marks its thread, and the mark stays', () => {
      const store = useDesktopPanelStore.getState();
      store.applyAction(action(1));
      store.applyAction(action(1, 't2'));
      store.applyAction(action(2));
      expect(marked()).toEqual(['t1', 't2']);
    });

    test('the runner’s list replaces the marks on connect', () => {
      const store = useDesktopPanelStore.getState();
      store.applyAction(action(1));
      store.replaceUsedBy(['t2', 't3']);
      expect(marked()).toEqual(['t2', 't3']);
    });

    test('a deleted thread loses its mark, even with no actions loaded', () => {
      const store = useDesktopPanelStore.getState();
      store.replaceUsedBy(['t1', 't2']);
      store.clearThread('t1');
      expect(marked()).toEqual(['t2']);
    });
  });

  test('regression: the live view follows the window of the app the agent acts on', () => {
    // The agent worked on one app, but the live view showed the whole screen.
    const store = useDesktopPanelStore.getState();
    store.applyAction({ ...action(1), app: 'electron' });
    expect(useDesktopPanelStore.getState().streamSource).toBe('window');
    expect(useDesktopPanelStore.getState().streamApp).toBe('electron');

    // A failed action, or one with no app, does not move it.
    useDesktopPanelStore.getState().applyAction({ ...action(2), app: 'gedit', ok: false });
    useDesktopPanelStore.getState().applyAction(action(3));
    expect(useDesktopPanelStore.getState().streamApp).toBe('electron');

    // The user's own choice stops following the agent's app.
    useDesktopPanelStore.getState().setStreamSource('screen');
    expect(useDesktopPanelStore.getState().streamSource).toBe('screen');
    expect(useDesktopPanelStore.getState().streamApp).toBeNull();
  });
});
