import { afterEach, beforeEach, expect, test } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, fireEvent, render } from '@testing-library/react';
import { useLayoutEffect, useRef } from 'react';

import {
  FIRST_BUFFER_ROWS,
  SCROLL_BUFFER_ROWS,
  useVirtualWindow,
} from '@/components/thread/use-virtual-window';

/** How the mounted rows grow after a thread is opened (`useVirtualWindow`). */

const ROW_KEYS = Array.from({ length: 200 }, (_, index) => `row-${index}`);
const INDEX_BY_KEY = new Map(ROW_KEYS.map((key, index) => [key, index]));
/** A viewport of five rows, opened in the middle of the thread. */
const VIEWPORT_HEIGHT = 500;
const ROW_HEIGHT = 84; // 100 with the gap
const OPENED_AT = 10_000;

let frames: (() => void)[] = [];

function List() {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const { indexes } = useVirtualWindow({
    rowKeys: ROW_KEYS,
    indexByKey: INDEX_BY_KEY,
    estimateRowHeight: () => ROW_HEIGHT,
    sectionStartOf: (index) => index,
    scrollRef,
    containerRef,
  });
  // As `useFrozenScroll` restores a position: before the first paint, announced
  // with a scroll event.
  useLayoutEffect(() => {
    const viewport = scrollRef.current!;
    // jsdom lays nothing out: the list starts at the top of the scrolled content.
    containerRef.current!.getBoundingClientRect = () => new DOMRect(0, -viewport.scrollTop, 600, 0);
    viewport.scrollTop = OPENED_AT;
    fireEvent.scroll(viewport);
  }, []);
  return (
    <div
      ref={(element) => {
        scrollRef.current = element;
        if (!element) return;
        Object.defineProperty(element, 'offsetHeight', { value: VIEWPORT_HEIGHT });
        Object.defineProperty(element, 'offsetWidth', { value: 600 });
      }}
    >
      <div ref={containerRef} data-testid="rows" data-indexes={indexes.join(' ')} />
    </div>
  );
}

/** Paints one frame: its callbacks, then the task that follows it. */
async function paint() {
  await act(async () => {
    const due = frames;
    frames = [];
    for (const callback of due) callback();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
}

beforeEach(() => {
  frames = [];
  stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
  stubGlobal('cancelAnimationFrame', () => {});
});
afterEach(() => unstubAllGlobals());

test('the first paint mounts the rows in view, and the buffer follows in steps', async () => {
  const view = render(<List />);
  const mounted = () =>
    (view.getByTestId('rows').dataset.indexes ?? '').split(' ').filter(Boolean).map(Number);

  const first = mounted();
  expect(first).toContain(100);
  expect(first).toContain(104);
  expect(first[0]).toBe(100 - FIRST_BUFFER_ROWS);
  expect(first.length).toBeLessThan(15);

  const commits = [first];
  for (let i = 0; i < 6; i++) {
    await paint();
    commits.push(mounted());
  }
  const starts = commits.map((indexes) => indexes[0]);
  // No step adds the whole buffer, and it ends at its full size.
  for (let i = 1; i < starts.length; i++) {
    expect(starts[i - 1] - starts[i]).toBeGreaterThanOrEqual(0);
    expect(starts[i - 1] - starts[i]).toBeLessThan(SCROLL_BUFFER_ROWS / 2);
  }
  expect(starts.at(-1)).toBe(100 - SCROLL_BUFFER_ROWS);
  expect(commits.at(-1)!.at(-1)! - first.at(-1)!).toBe(SCROLL_BUFFER_ROWS - FIRST_BUFFER_ROWS);
});
