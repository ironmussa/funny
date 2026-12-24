import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, render } from '@testing-library/react';
import { useRef } from 'react';

import { GRID_GLIDE_MS } from '@/components/live-columns/grid-glide';
import { useGridColumnFocus } from '@/components/live-columns/grid-thread-opener';
import { useColumnFocusRequest } from '@/components/live-columns/use-column-focus-request';
import { useGridRevealColumn } from '@/components/live-columns/use-grid-reveal-column';

const COLUMN_IDS = ['c0', 'c1'];
const CELLS = { '0': 't-a', '1': 't-b' };

const originalMatchMedia = window.matchMedia;

function setReducedMotion(reduced: boolean) {
  window.matchMedia = (query) =>
    Object.assign(new EventTarget(), {
      matches: reduced && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
    });
}

function frames(count: number) {
  return act(async () => {
    for (let i = 0; i < count; i++) await new Promise((r) => requestAnimationFrame(r));
  });
}

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  useGridColumnFocus.setState({ request: null });
});

function Grid({ selected }: { selected: string }) {
  const ref = useGridRevealColumn(COLUMN_IDS, CELLS, selected);
  return (
    <div ref={ref} data-testid="grid">
      <div data-testid="grid-col-0" />
      <div data-testid="grid-col-1" />
    </div>
  );
}

describe('useGridRevealColumn', () => {
  /** Selects the second thread, whose column is past the right edge. */
  async function selectOffscreenThread() {
    const view = render(<Grid selected="t-a" />);
    const grid = view.getByTestId('grid');
    Object.defineProperty(grid, 'clientWidth', { value: 600 });
    grid.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
    view.getByTestId('grid-col-1').getBoundingClientRect = () => new DOMRect(600, 0, 600, 400);
    view.rerender(<Grid selected="t-b" />);
    await frames(3);
    return grid;
  }

  test('glides to the selected thread', async () => {
    setReducedMotion(false);
    const grid = await selectOffscreenThread();
    expect(grid.scrollLeft).toBeGreaterThan(0);
    expect(grid.scrollLeft).toBeLessThan(600);
    await act(() => new Promise((resolve) => setTimeout(resolve, GRID_GLIDE_MS + 50)));
    expect(grid.scrollLeft).toBe(600);
  });

  test('scrolls in one step for a user who asked for less motion', async () => {
    setReducedMotion(true);
    const grid = await selectOffscreenThread();
    expect(grid.scrollLeft).toBe(600);
  });
});

function Column() {
  const ref = useRef<HTMLDivElement>(null);
  useColumnFocusRequest(ref, 't-b', false);
  return (
    <div ref={ref}>
      <div data-testid="prompt-editor" contentEditable="true" tabIndex={0} />
    </div>
  );
}

describe('useColumnFocusRequest', () => {
  beforeEach(() => useGridColumnFocus.setState({ request: null }));

  test('keeps asking a column that cannot take the focus yet, without scrolling', async () => {
    const view = render(<Column />);
    const prompt = view.getByTestId('prompt-editor');
    const realFocus = prompt.focus.bind(prompt);
    let onScreen = false;
    const focus = mock((_options?: FocusOptions) => {
      if (onScreen) realFocus();
    });
    prompt.focus = focus;

    act(() => useGridColumnFocus.getState().requestFocus('t-b'));
    await frames(3);
    expect(document.activeElement).not.toBe(prompt);
    expect(useGridColumnFocus.getState().request).not.toBeNull();

    onScreen = true;
    await frames(3);
    expect(document.activeElement).toBe(prompt);
    expect(useGridColumnFocus.getState().request).toBeNull();
    expect(focus.mock.calls.every(([options]) => options?.preventScroll === true)).toBe(true);
  });
});
