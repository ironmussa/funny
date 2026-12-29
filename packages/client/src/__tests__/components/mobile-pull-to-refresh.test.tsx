import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import { act, fireEvent, render, screen } from '@testing-library/react';

import { PullToRefresh } from '@/components/mobile/PullToRefresh';

const phase = () => screen.queryByTestId('pull-to-refresh-indicator')?.dataset.phase;

function renderList(edge: 'top' | 'bottom', scrollTop = 0) {
  const onRefresh = vi.fn(async () => {});
  render(
    <PullToRefresh edge={edge} onRefresh={onRefresh}>
      <div data-testid="scroller">
        <button data-testid="row" />
      </div>
    </PullToRefresh>,
  );
  const scroller = screen.getByTestId('scroller');
  scroller.style.overflowY = 'auto';
  Object.defineProperties(scroller, {
    scrollHeight: { value: 1000 },
    clientHeight: { value: 400 },
  });
  scroller.scrollTop = scrollTop;
  return onRefresh;
}

/** One finger from (100, 300), without lifting it; answers whether the browser may scroll. */
function drag(dy: number, dx = 0) {
  const row = screen.getByTestId('row');
  fireEvent.touchStart(row, { touches: [{ clientX: 100, clientY: 300 }] });
  return fireEvent.touchMove(row, { touches: [{ clientX: 100 + dx, clientY: 300 + dy }] });
}
const lift = () => fireEvent.touchEnd(screen.getByTestId('row'), { touches: [] });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('PullToRefresh', () => {
  test('pulling a list down from its top refreshes it when the finger lets go', async () => {
    const onRefresh = renderList('top');
    expect(drag(150)).toBe(false);
    expect(phase()).toBe('ready');
    expect(onRefresh).not.toHaveBeenCalled();

    lift();
    expect(phase()).toBe('refreshing');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(phase()).toBeUndefined();
  });

  test('pulling a chat up from its end refreshes it', () => {
    const onRefresh = renderList('bottom', 600);
    drag(-150);
    lift();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('a short pull goes back without refreshing', () => {
    const onRefresh = renderList('top');
    drag(40);
    expect(phase()).toBe('pulling');
    lift();
    expect(phase()).toBeUndefined();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  test.each([
    ['away from the edge', 'top', 200, 150, 0],
    ['a chat that is not at its end', 'bottom', 300, -150, 0],
    ['the other way', 'top', 0, -150, 0],
    ['sideways', 'top', 0, 60, 150],
  ] as const)('leaves the scroll to the browser: %s', (_name, edge, scrollTop, dy, dx) => {
    const onRefresh = renderList(edge, scrollTop);
    expect(drag(dy, dx)).toBe(true);
    lift();
    expect(phase()).toBeUndefined();
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
