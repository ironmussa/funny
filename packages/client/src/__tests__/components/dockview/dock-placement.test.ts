import { describe, expect, test } from 'bun:test';

import {
  rememberDockPlacements,
  rememberedDockPosition,
} from '@/components/dockview/dock-placement';

/** A dockview api holding groups of panel ids; closing removes a panel from its group. */
function fakeApi(groups: string[][]) {
  const state = groups.map((ids) => ({ ids: [...ids] }));
  const groupOf = (id: string) => state.find((g) => g.ids.includes(id));
  const panel = (id: string) => {
    const group = groupOf(id);
    if (!group) return undefined;
    return {
      id,
      group: {
        get panels() {
          return group.ids.map((pid) => ({ id: pid }));
        },
      },
    };
  };
  const api = { getPanel: panel };
  const close = (id: string) => {
    const group = groupOf(id);
    if (group) group.ids = group.ids.filter((pid) => pid !== id);
  };
  return { api, close };
}

describe('dock placement', () => {
  test('a dock closed from a shared group goes back beside its former mates', () => {
    const { api, close } = fakeApi([['center'], ['right:changes', 'browser', 'desktop']]);
    rememberDockPlacements(api, ['browser']);
    close('browser');
    expect(rememberedDockPosition(api, 'browser')).toEqual({
      direction: 'within',
      referencePanel: 'right:changes',
      index: 1,
    });
  });

  test('a dock that was alone in its group has no remembered position', () => {
    const { api, close } = fakeApi([['center'], ['browser']]);
    rememberDockPlacements(api, ['browser']);
    close('browser');
    expect(rememberedDockPosition(api, 'browser')).toBeUndefined();
  });

  test('panels closed together still find each other when re-added in turn', () => {
    const { api, close } = fakeApi([['center'], ['right:changes', 'right:history']]);
    rememberDockPlacements(api, ['right:changes', 'right:history']);
    close('right:changes');
    close('right:history');
    // The first one has no open mate: it takes its default place.
    expect(rememberedDockPosition(api, 'right:changes')).toBeUndefined();
  });

  test('a mate that is gone is skipped for the next one still open', () => {
    const { api, close } = fakeApi([['center'], ['a', 'b', 'browser']]);
    rememberDockPlacements(api, ['browser']);
    close('browser');
    close('a');
    expect(rememberedDockPosition(api, 'browser')).toEqual({
      direction: 'within',
      referencePanel: 'b',
      index: 1,
    });
  });

  test('a dock never closed by the layout uses its default place', () => {
    const { api } = fakeApi([['center']]);
    expect(rememberedDockPosition(api, 'desktop')).toBeUndefined();
  });
});
