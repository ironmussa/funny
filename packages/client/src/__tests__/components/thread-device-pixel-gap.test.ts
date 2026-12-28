import { describe, expect, test } from 'bun:test';

import { devicePixelGap } from '@/components/thread/message-stream-scroll-utils';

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
