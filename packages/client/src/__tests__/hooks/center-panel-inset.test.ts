import { describe, expect, test } from 'bun:test';

import { centerPanelInset } from '@/hooks/use-center-panel-inset';

describe('centerPanelInset', () => {
  test('leaves room for the right pane and the terminal around the center', () => {
    expect(centerPanelInset({ right: 1880, bottom: 1080 }, { right: 1480, bottom: 780 })).toEqual({
      right: 400,
      bottom: 300,
    });
  });

  test('covers everything when no panel is open beside the center', () => {
    expect(centerPanelInset({ right: 1880, bottom: 1080 }, { right: 1880, bottom: 1080 })).toEqual({
      right: 0,
      bottom: 0,
    });
  });

  test('never returns a negative inset (rounding, center overflowing)', () => {
    expect(centerPanelInset({ right: 1000, bottom: 500 }, { right: 1000.4, bottom: 501 })).toEqual({
      right: 0,
      bottom: 0,
    });
  });
});
