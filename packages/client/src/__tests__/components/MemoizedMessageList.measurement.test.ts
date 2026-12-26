import { afterEach, describe, expect, test, vi } from 'bun:test';

import {
  createRowEstimateCache,
  getRowBottomFromRenderedOffset,
  type FontConfig,
} from '@/components/thread/MemoizedMessageList.measurement';
import type { VirtualRow } from '@/components/thread/MemoizedMessageList.virtualRows';

describe('getRowBottomFromRenderedOffset', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function mountRow(offset?: string) {
    const row = document.createElement('div');
    if (offset !== undefined) row.dataset.rowOffset = offset;
    document.body.appendChild(row);
    return row;
  }

  test('adds the measured height to the offset the row was rendered at', () => {
    expect(getRowBottomFromRenderedOffset(mountRow('120'), 40)).toBe(160);
  });

  test('reads no layout, so measuring a row cannot force a reflow', () => {
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    getRowBottomFromRenderedOffset(mountRow('0'), 40);
    expect(rectSpy).not.toHaveBeenCalled();
  });

  test('returns undefined for a detached row or a row without an offset', () => {
    const detached = document.createElement('div');
    detached.dataset.rowOffset = '10';
    expect(getRowBottomFromRenderedOffset(detached, 40)).toBeUndefined();
    expect(getRowBottomFromRenderedOffset(mountRow(), 40)).toBeUndefined();
  });
});

describe('createRowEstimateCache', () => {
  const fonts: FontConfig = {
    proseFont: '14px sans-serif',
    proseLineHeight: 20,
    codeLineHeight: 18,
  };
  const NARROW = 248;
  const WIDE = 1064;

  function messageRow(msg: { content: string; images?: object[] }): VirtualRow {
    const item = { type: 'message', msg: { id: 'u1', role: 'user', ...msg } } as never;
    return { type: 'item', key: 'u1', itemIndex: 0, item };
  }

  // Six attached files wrap into more rows of chips in a narrow list than in a
  // wide one, so the fresh estimate depends on the width. The width stands in
  // for anything that changes a fresh estimate while the layout key stays the
  // same, as pretext does once it has prepared a text.
  const ATTACHED_FILES = Array.from({ length: 6 }, (_, i) => `<file path="src/f${i}.ts"></file>`);
  function userRow(content = 'look at these'): VirtualRow {
    return messageRow({
      content: `<referenced-files>\n${ATTACHED_FILES.join('\n')}\n</referenced-files>\n${content}`,
    });
  }

  test('images take one line, whatever their number and the width of the list', () => {
    const estimate = (count: number, width: number) =>
      createRowEstimateCache().estimate(
        messageRow({ content: 'look', images: Array.from({ length: count }, () => ({})) }),
        width,
        fonts,
        'layout',
      );

    expect(estimate(6, NARROW)).toBe(estimate(1, WIDE));
    expect(estimate(1, WIDE)).toBeGreaterThan(estimate(0, WIDE));
  });

  test('a collapsed user card counts its clamped lines, its padding and its hover footer', () => {
    const content = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n');

    expect(createRowEstimateCache().estimate(messageRow({ content }), 0, fonts, 'layout')).toBe(
      146,
    );
  });

  test('keeps a row estimate from one render to the next', () => {
    const cache = createRowEstimateCache();
    const first = cache.estimate(userRow(), NARROW, fonts, 'layout');
    const fresh = createRowEstimateCache().estimate(userRow(), WIDE, fonts, 'layout');

    expect(fresh).not.toBe(first);
    expect(cache.estimate(userRow(), WIDE, fonts, 'layout')).toBe(first);
  });

  test('estimates again when the layout changes', () => {
    const cache = createRowEstimateCache();
    const first = cache.estimate(userRow(), NARROW, fonts, 'narrow');

    expect(cache.estimate(userRow(), WIDE, fonts, 'wide')).not.toBe(first);
  });

  test('estimates again when the row content changes', () => {
    const cache = createRowEstimateCache();
    const first = cache.estimate(userRow(), NARROW, fonts, 'layout');

    expect(cache.estimate(userRow('look at these, please'), WIDE, fonts, 'layout')).not.toBe(first);
  });

  test('estimates again after clear', () => {
    const cache = createRowEstimateCache();
    const first = cache.estimate(userRow(), NARROW, fonts, 'layout');
    cache.clear();

    expect(cache.estimate(userRow(), WIDE, fonts, 'layout')).not.toBe(first);
  });
});
