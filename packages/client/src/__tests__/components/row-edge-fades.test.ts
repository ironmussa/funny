import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';

const { dropEdgeFadesOffscreen } = await import('@/components/thread/row-edge-fades');

let observers: FakeObserver[] = [];

class FakeObserver {
  observed = new Set<Element>();
  constructor(
    private readonly callback: (entries: { target: Element; isIntersecting: boolean }[]) => void,
    readonly init: IntersectionObserverInit,
  ) {
    observers.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
  report(target: Element, isIntersecting: boolean) {
    if (this.observed.has(target)) this.callback([{ target, isIntersecting }]);
  }
}

describe('dropEdgeFadesOffscreen', () => {
  beforeEach(() => {
    observers = [];
    stubGlobal('IntersectionObserver', FakeObserver);
  });
  afterEach(() => {
    unstubAllGlobals();
  });

  test('a row has no fades while it is off screen, and has them again when it is back', () => {
    const row = document.createElement('div');
    const stop = dropEdgeFadesOffscreen(row);
    // A row is mounted out of view more often than in it.
    expect(row).toHaveAttribute('data-edge-fades-off');

    observers[0].report(row, true);
    expect(row).not.toHaveAttribute('data-edge-fades-off');

    observers[0].report(row, false);
    expect(row).toHaveAttribute('data-edge-fades-off');
    stop();
  });

  test('the rows of every list share one observer, on the window', () => {
    const rows = [document.createElement('div'), document.createElement('div')];
    const stops = rows.map(dropEdgeFadesOffscreen);

    expect(observers).toHaveLength(1);
    // The window, not a list's scroller: a column scrolled out sideways is off screen too.
    expect(observers[0].init.root).toBeNull();
    for (const stop of stops) stop();
    expect(observers[0].observed.size).toBe(0);
  });

  test('without IntersectionObserver the fades stay', () => {
    stubGlobal('IntersectionObserver', undefined);
    const row = document.createElement('div');
    dropEdgeFadesOffscreen(row)();
    expect(row).not.toHaveAttribute('data-edge-fades-off');
  });
});
