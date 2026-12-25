import { describe, expect, it } from 'bun:test';

import { containBox, strokeInPicture } from './draw-annotation-image';

describe('drawing over the page', () => {
  it('maps a stroke to the pixels of a page that fills the overlay', () => {
    const stroke = { color: '#ef4444', points: [{ x: 0.5, y: 0.25 }] };
    expect(strokeInPicture(stroke, { x: 0, y: 0, w: 1, h: 1 }, 1920, 1080)).toEqual([
      { x: 960, y: 270 },
    ]);
  });

  it('leaves out the margins beside a device narrower than the panel', () => {
    const box = containBox(2, 1);
    expect(box).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
    const stroke = {
      color: '#ef4444',
      points: [
        { x: 0.25, y: 0 },
        { x: 0.75, y: 1 },
      ],
    };
    expect(strokeInPicture(stroke, box, 400, 400)).toEqual([
      { x: 0, y: 0 },
      { x: 400, y: 400 },
    ]);
  });

  it('leaves out the margins above a device wider than the panel', () => {
    expect(containBox(1, 2)).toEqual({ x: 0, y: 0.25, w: 1, h: 0.5 });
  });
});
