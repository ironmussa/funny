import { describe, expect, test } from 'bun:test';

import { devicePixelGap, pixelGaps } from '@/components/thread/message-stream-scroll-utils';

describe('devicePixelGap', () => {
  test.each([
    [5000, 1, 0],
    [5000.25, 1, 0.75],
    [5000.25, 2, 0.25],
    [5000.4, 1.25, 0.4],
  ])('height %d at ratio %d misses %d', (height, ratio, gap) => {
    expect(devicePixelGap(height, ratio)).toBeCloseTo(gap, 5);
  });

  test('float noise above a whole pixel does not add one', () => {
    expect(devicePixelGap(5000.0001, 1)).toBe(0);
  });
});

// Regression: the prompt moved by a pixel when the scroll reached the bottom.
describe('pixelGaps', () => {
  const base = {
    content: 3000,
    dock: 150,
    viewport: 500,
    overflows: true,
    contentGap: null,
    devicePixelRatio: 1,
  };

  test('makes up for a dock of fractional height', () => {
    expect(pixelGaps({ ...base, dock: 150.75 })).toEqual({ content: 0, dock: 0.25 });
  });

  test('makes up for a viewport of fractional height', () => {
    expect(pixelGaps({ ...base, viewport: 500.25 })).toEqual({ content: 0, dock: 0.25 });
  });

  test('leaves the content where it is while the user reads above', () => {
    expect(pixelGaps({ ...base, content: 3000.5, contentGap: 0.25 })).toEqual({
      content: 0.25,
      dock: 0.25,
    });
  });

  test('adds nothing when the conversation fits', () => {
    expect(pixelGaps({ ...base, content: 100.5, overflows: false })).toEqual({
      content: 0,
      dock: 0,
    });
  });
});
