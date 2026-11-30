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
  beforeEach(() => useDesktopPanelStore.setState({ byThread: {} }));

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
});
