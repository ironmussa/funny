import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';

import {
  afterGridGlide,
  GRID_GLIDE_MS,
  glideGridTo,
  holdDuringUserScroll,
  MAX_GLIDE_WAIT_MS,
  USER_SCROLL_REST_MS,
} from '@/components/live-columns/grid-glide';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('grid glide', () => {
  let grid: HTMLDivElement;
  beforeEach(() => {
    grid = document.createElement('div');
    document.body.append(grid);
    stubGlobal('matchMedia', () => ({ matches: false }));
  });
  afterEach(async () => {
    // A glide left under way would hold the next test's.
    grid.dispatchEvent(new Event('touchstart'));
    grid.remove();
    unstubAllGlobals();
  });

  test('what waits for the grid runs at once while it stands still', () => {
    const run = vi.fn();
    afterGridGlide(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('what waits runs once the glide arrived', async () => {
    glideGridTo(grid, 600);
    const at: number[] = [];
    afterGridGlide(() => at.push(grid.scrollLeft));
    expect(at).toEqual([]);
    await sleep(GRID_GLIDE_MS + 80);
    expect(at).toEqual([600]);
  });

  test('the arrival is painted before what waits runs', async () => {
    const frames: (() => void)[] = [];
    stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback));
    glideGridTo(grid, 600);
    const run = vi.fn();
    afterGridGlide(run);
    await sleep(GRID_GLIDE_MS + 10);
    frames.shift()?.();
    expect(grid.scrollLeft).toBe(600);
    expect(run).not.toHaveBeenCalled();
    frames.shift()?.();
    await sleep(5);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('a page that gets no frames still arrives', async () => {
    stubGlobal('requestAnimationFrame', () => 0);
    glideGridTo(grid, 600);
    const run = vi.fn();
    afterGridGlide(run);
    await sleep(GRID_GLIDE_MS + 550);
    expect(grid.scrollLeft).toBe(600);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('glides that follow one another do not hold what waits for ever', async () => {
    const run = vi.fn();
    glideGridTo(grid, 600);
    afterGridGlide(run);
    const startedAt = performance.now();
    let target = 0;
    while (performance.now() - startedAt < MAX_GLIDE_WAIT_MS + 60) {
      glideGridTo(grid, (target += 100));
      await sleep(40);
    }
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('a sideways wheel takes the scroll from the glide, one over a thread does not', () => {
    const run = vi.fn();
    glideGridTo(grid, 600);
    afterGridGlide(run);
    grid.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 }));
    expect(run).not.toHaveBeenCalled();
    grid.dispatchEvent(new WheelEvent('wheel', { deltaX: 40 }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  test('a user who asked for less motion gets there in one step', () => {
    stubGlobal('matchMedia', () => ({ matches: true }));
    glideGridTo(grid, 600);
    expect(grid.scrollLeft).toBe(600);
    const run = vi.fn();
    afterGridGlide(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  describe("the user's own sideways scroll", () => {
    let stop = () => {};
    beforeEach(() => {
      stop = holdDuringUserScroll(grid);
    });
    afterEach(() => stop());

    const scrollTo = (left: number) => {
      grid.scrollLeft = left;
      grid.dispatchEvent(new Event('scroll'));
    };

    test('what waits runs once the grid rests', async () => {
      scrollTo(100);
      const run = vi.fn();
      afterGridGlide(run);
      await sleep(USER_SCROLL_REST_MS / 2);
      scrollTo(200);
      await sleep(USER_SCROLL_REST_MS / 2 + 20);
      expect(run).not.toHaveBeenCalled();
      await sleep(USER_SCROLL_REST_MS);
      expect(run).toHaveBeenCalledTimes(1);
    });

    test('a scroll that goes on does not hold it for ever', async () => {
      scrollTo(1);
      const run = vi.fn();
      afterGridGlide(run);
      const startedAt = performance.now();
      for (let left = 2; performance.now() - startedAt < MAX_GLIDE_WAIT_MS + 60; left++) {
        scrollTo(left);
        await sleep(40);
      }
      expect(run).toHaveBeenCalledTimes(1);
    });

    test("the scroll event of a glide's arrival is not the user's", async () => {
      glideGridTo(grid, 600);
      await sleep(GRID_GLIDE_MS + 80);
      grid.dispatchEvent(new Event('scroll'));
      const run = vi.fn();
      afterGridGlide(run);
      expect(run).toHaveBeenCalledTimes(1);
    });

    test('what waits runs when the grid goes away', () => {
      scrollTo(100);
      const run = vi.fn();
      afterGridGlide(run);
      stop();
      expect(run).toHaveBeenCalledTimes(1);
    });
  });
});
