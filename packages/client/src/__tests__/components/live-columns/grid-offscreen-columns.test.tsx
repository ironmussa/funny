import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { render } from '@testing-library/react';
import { useRef } from 'react';

import {
  GRID_COLUMN_ATTR,
  OFFSCREEN_COLUMN_ATTR,
  OFFSCREEN_COLUMN_MARGIN_PX,
  REVEAL_SCROLLER_ATTR,
  useGridOffscreenColumns,
} from '@/components/live-columns/use-grid-offscreen-columns';

type Callback = (entries: Pick<IntersectionObserverEntry, 'isIntersecting' | 'target'>[]) => void;

const shown: string[] = [];
const onColumnShown = (column: Element) => {
  shown.push(column.getAttribute('data-testid') ?? '');
};

class FakeObserver {
  static last: FakeObserver | null = null;
  observed: Element[] = [];
  disconnected = false;
  constructor(
    readonly callback: Callback,
    readonly options: IntersectionObserverInit,
  ) {
    FakeObserver.last = this;
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  disconnect() {
    this.disconnected = true;
  }
  report(el: Element, isIntersecting: boolean) {
    this.callback([{ target: el, isIntersecting }]);
  }
}

const original = globalThis.IntersectionObserver;
beforeEach(() => {
  FakeObserver.last = null;
  shown.length = 0;
  (globalThis as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver;
});
afterEach(() => {
  globalThis.IntersectionObserver = original;
});

function Grid({ columns }: { columns: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useGridOffscreenColumns(ref, columns.join(','), onColumnShown);
  return (
    <div ref={ref}>
      {columns.map((id) => (
        <div key={id} data-testid={id} {...{ [GRID_COLUMN_ATTR]: '' }}>
          <div data-testid={`${id}-scroller`} {...{ [REVEAL_SCROLLER_ATTR]: '' }} />
        </div>
      ))}
    </div>
  );
}

/** Gives a scroller a scrollable size and records every offset written to it. */
function fakeScroller(
  el: HTMLElement,
  {
    scrollTop,
    scrollHeight = 1000,
    clientHeight = 400,
  }: { scrollTop: number; scrollHeight?: number; clientHeight?: number },
) {
  const writes: number[] = [];
  let top = scrollTop;
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v;
      writes.push(v);
    },
  });
  return writes;
}

/** Runs requestAnimationFrame callbacks on demand, one frame at a time. */
function manualFrames() {
  const queue: FrameRequestCallback[] = [];
  const originalRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => queue.push(cb);
  return {
    frame() {
      queue.splice(0).forEach((cb) => cb(0));
    },
    restore() {
      globalThis.requestAnimationFrame = originalRaf;
    },
  };
}

describe('useGridOffscreenColumns', () => {
  test('watches every column against the grid, one column past each edge', () => {
    const { getByTestId } = render(<Grid columns={['a', 'b']} />);
    const observer = FakeObserver.last!;
    expect(observer.observed).toEqual([getByTestId('a'), getByTestId('b')]);
    expect(observer.options.rootMargin).toBe(`0px ${OFFSCREEN_COLUMN_MARGIN_PX}px`);
    expect(observer.options.root).toBe(getByTestId('a').parentElement);
  });

  test('a column out of range is hidden and shown again when it comes back', () => {
    const { getByTestId } = render(<Grid columns={['a', 'b']} />);
    const b = getByTestId('b');
    FakeObserver.last!.report(b, false);
    expect(b.hasAttribute(OFFSCREEN_COLUMN_ATTR)).toBe(true);
    FakeObserver.last!.report(b, true);
    expect(b.hasAttribute(OFFSCREEN_COLUMN_ATTR)).toBe(false);
  });

  test('a column added past the edge keeps the caret its prompt just took', () => {
    const { getByTestId } = render(<Grid columns={['a', 'b']} />);
    const b = getByTestId('b');
    const prompt = b.appendChild(document.createElement('textarea'));
    prompt.focus();
    FakeObserver.last!.report(b, false);
    expect(b.hasAttribute(OFFSCREEN_COLUMN_ATTR)).toBe(false);

    prompt.blur();
    FakeObserver.last!.report(b, false);
    expect(b.hasAttribute(OFFSCREEN_COLUMN_ATTR)).toBe(true);
  });

  test('a change of columns watches the new set and shows the old ones', () => {
    const { getByTestId, rerender } = render(<Grid columns={['a', 'b']} />);
    const first = FakeObserver.last!;
    first.report(getByTestId('b'), false);

    rerender(<Grid columns={['a', 'b', 'c']} />);
    expect(first.disconnected).toBe(true);
    expect(getByTestId('b').hasAttribute(OFFSCREEN_COLUMN_ATTR)).toBe(false);
    expect(FakeObserver.last!.observed).toHaveLength(3);
  });

  test('reports each column on screen, one never marked included', () => {
    const { getByTestId } = render(<Grid columns={['a', 'b']} />);
    FakeObserver.last!.report(getByTestId('a'), true);
    FakeObserver.last!.report(getByTestId('b'), false);
    expect(shown).toEqual(['a']);
    FakeObserver.last!.report(getByTestId('b'), true);
    expect(shown).toEqual(['a', 'b']);
  });

  // Regression: a column scrolled back into view showed a blank thread until
  // the user scrolled it vertically.
  test('a column coming back nudges its scroller for a frame and puts it back', () => {
    const frames = manualFrames();
    try {
      const { getByTestId } = render(<Grid columns={['a', 'b']} />);
      const writes = fakeScroller(getByTestId('b-scroller'), { scrollTop: 300 });
      FakeObserver.last!.report(getByTestId('b'), false);
      FakeObserver.last!.report(getByTestId('b'), true);
      expect(writes).toEqual([299]);
      frames.frame();
      expect(writes).toEqual([299]);
      frames.frame();
      expect(writes).toEqual([299, 300]);
    } finally {
      frames.restore();
    }
  });

  test('a scroller at the bottom goes back to the bottom, one at the top moves down', () => {
    const frames = manualFrames();
    try {
      const { getByTestId } = render(<Grid columns={['a', 'b']} />);
      const bottom = fakeScroller(getByTestId('a-scroller'), { scrollTop: 600 });
      const topWrites = fakeScroller(getByTestId('b-scroller'), { scrollTop: 0 });
      for (const id of ['a', 'b']) {
        FakeObserver.last!.report(getByTestId(id), false);
        FakeObserver.last!.report(getByTestId(id), true);
      }
      frames.frame();
      frames.frame();
      expect(bottom).toEqual([599, 1000]);
      expect(topWrites).toEqual([1, 0]);
    } finally {
      frames.restore();
    }
  });

  // Regression: a thread that grew while its column was hidden went back to
  // its old offset, and stopped following new messages.
  test('a scroller that moved during the nudge is left where it is', () => {
    const frames = manualFrames();
    try {
      const { getByTestId } = render(<Grid columns={['a', 'b']} />);
      const scroller = getByTestId('b-scroller');
      const writes = fakeScroller(scroller, { scrollTop: 300 });
      FakeObserver.last!.report(getByTestId('b'), false);
      FakeObserver.last!.report(getByTestId('b'), true);
      scroller.scrollTop = 600;
      frames.frame();
      frames.frame();
      expect(writes).toEqual([299, 600]);
    } finally {
      frames.restore();
    }
  });

  test('a column that was never hidden is not nudged', () => {
    const { getByTestId } = render(<Grid columns={['a']} />);
    const writes = fakeScroller(getByTestId('a-scroller'), { scrollTop: 300 });
    FakeObserver.last!.report(getByTestId('a'), true);
    expect(writes).toEqual([]);
  });
});
