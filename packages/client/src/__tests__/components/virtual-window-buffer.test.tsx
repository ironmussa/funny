import { afterEach, beforeEach, expect, test } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, fireEvent, render } from '@testing-library/react';
import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

import { VIRTUAL_ROW_GAP_PX } from '@/components/thread/MemoizedMessageList.measurement';
import {
  FIRST_BUFFER_ROWS,
  SCROLL_BUFFER_ROWS,
  useVirtualWindow,
} from '@/components/thread/use-virtual-window';
import { liveLandings } from '@/stores/live-landing-queue';

/** How the mounted rows grow after a thread is opened (`useVirtualWindow`). */

const ROW_KEYS = Array.from({ length: 200 }, (_, index) => `row-${index}`);
const INDEX_BY_KEY = new Map(ROW_KEYS.map((key, index) => [key, index]));
/** A viewport of five rows, opened in the middle of the thread. */
const VIEWPORT_HEIGHT = 500;
const ROW_HEIGHT = 100 - VIRTUAL_ROW_GAP_PX; // 100 with the gap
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

test('the buffer does not grow while other columns wait to land', async () => {
  const view = render(<List />);
  const firstRow = () => Number((view.getByTestId('rows').dataset.indexes ?? '').split(' ')[0]);
  const landed: string[] = [];
  const land = (id: string) =>
    liveLandings.land(id, () => {
      landed.push(id);
      return true;
    });
  void land('second');
  void land('third');

  while (landed.length < 2) {
    await paint();
    expect(firstRow()).toBe(100 - FIRST_BUFFER_ROWS);
  }
  for (let i = 0; i < 8; i++) await paint();
  expect(firstRow()).toBe(100 - SCROLL_BUFFER_ROWS);
});

/** The list under its scroll viewport, as in the app: the viewport's ref is set after the list's effects. */
function PlacedList({ commits }: { commits: number[][] }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // As the message stream places a thread: before the first paint. Its scroll
  // event comes a frame later.
  useLayoutEffect(() => {
    scrollRef.current!.scrollTop = OPENED_AT;
  }, []);
  const attach = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    if (!element) return;
    Object.defineProperty(element, 'offsetHeight', { value: VIEWPORT_HEIGHT });
    Object.defineProperty(element, 'offsetWidth', { value: 600 });
    element.scrollTo = ((options: ScrollToOptions) => {
      element.scrollTop = options.top ?? 0;
    }) as typeof element.scrollTo;
  }, []);
  return (
    <div data-testid="viewport" ref={attach}>
      <PlacedRows scrollRef={scrollRef} commits={commits} />
    </div>
  );
}

function PlacedRows({
  scrollRef,
  commits,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  commits: number[][];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { indexes } = useVirtualWindow({
    rowKeys: ROW_KEYS,
    indexByKey: INDEX_BY_KEY,
    estimateRowHeight: () => ROW_HEIGHT,
    sectionStartOf: (index) => index,
    scrollRef,
    containerRef,
  });
  useLayoutEffect(() => {
    commits.push(indexes);
  });
  return <div ref={containerRef} />;
}

test('attaching to the viewport keeps the scroll where the thread was placed', () => {
  const commits: number[][] = [];
  const view = render(<PlacedList commits={commits} />);
  // In the app the first measure of the rows renders the list again.
  view.rerender(<PlacedList commits={commits} />);

  expect(view.getByTestId('viewport').scrollTop).toBe(OPENED_AT);
  expect(commits.at(-1)).toContain(100);
  // No commit mounted the thread's first rows on the way.
  expect(commits.some((indexes) => indexes.includes(0))).toBe(false);
});
