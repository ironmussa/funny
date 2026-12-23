import { beforeEach, expect, test } from 'bun:test';

import { wheelZoomFactor } from '@/components/browser-panel/use-viewport-zoom';
import { useBrowserZoomStore } from '@/stores/browser-zoom-store';

const zoom = () => useBrowserZoomStore.getState().zoom;
const { zoomBy, resetZoom } = useBrowserZoomStore.getState();

beforeEach(resetZoom);

test('the small steps of a trackpad pinch add up from the fitted size', () => {
  for (let i = 0; i < 50; i++) zoomBy(wheelZoomFactor({ deltaY: -2, deltaMode: 0 }));
  expect(zoom()).toBeCloseTo(2 ** (100 / 300));
});

test('zooming out ends exactly at the fitted size, never below', () => {
  zoomBy(1.25);
  zoomBy(1.25);
  zoomBy(1 / 1.25);
  zoomBy(1 / 1.25);
  expect(zoom()).toBe(1);
  zoomBy(0.5);
  expect(zoom()).toBe(1);
});

test('a wheel that counts lines zooms like one that counts pixels', () => {
  expect(wheelZoomFactor({ deltaY: 3, deltaMode: 1 })).toBe(
    wheelZoomFactor({ deltaY: 120, deltaMode: 0 }),
  );
});
