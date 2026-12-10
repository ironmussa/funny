import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { render } from '@testing-library/react';
import { useRef } from 'react';

import {
  GRID_COLUMN_ATTR,
  OFFSCREEN_COLUMN_ATTR,
  OFFSCREEN_COLUMN_MARGIN_PX,
  useGridOffscreenColumns,
} from '@/components/live-columns/use-grid-offscreen-columns';

type Callback = (entries: Pick<IntersectionObserverEntry, 'isIntersecting' | 'target'>[]) => void;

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
  (globalThis as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver;
});
afterEach(() => {
  globalThis.IntersectionObserver = original;
});

function Grid({ columns }: { columns: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useGridOffscreenColumns(ref, columns.join(','));
  return (
    <div ref={ref}>
      {columns.map((id) => (
        <div key={id} data-testid={id} {...{ [GRID_COLUMN_ATTR]: '' }} />
      ))}
    </div>
  );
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

  test('a change of columns watches the new set and shows the old ones', () => {
    const { getByTestId, rerender } = render(<Grid columns={['a', 'b']} />);
    const first = FakeObserver.last!;
    first.report(getByTestId('b'), false);

    rerender(<Grid columns={['a', 'b', 'c']} />);
    expect(first.disconnected).toBe(true);
    expect(getByTestId('b').hasAttribute(OFFSCREEN_COLUMN_ATTR)).toBe(false);
    expect(FakeObserver.last!.observed).toHaveLength(3);
  });
});
