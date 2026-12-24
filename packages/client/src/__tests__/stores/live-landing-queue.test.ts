import { beforeEach, describe, expect, test } from 'bun:test';

import { createLandingQueue } from '@/stores/live-landing-queue';

/** A queue whose frames are painted by hand. */
function setup(ranks: Record<string, number> = {}) {
  const landed: string[] = [];
  const waits: number[] = [];
  let clock = 0;
  let onPaint: (() => void) | null = null;
  let onStill: (() => void) | null = null;
  let gliding = false;
  const queue = createLandingQueue({
    rank: (threadId) => ranks[threadId] ?? 1,
    afterPaint: (fn) => {
      expect(onPaint).toBeNull();
      onPaint = fn;
    },
    whenStill: (fn) => {
      if (gliding) onStill = fn;
      else fn();
    },
    now: () => clock,
    waited: (ms) => waits.push(ms),
  });
  return {
    queue,
    ranks,
    landed,
    waits,
    land: (id: string, wanted = true) =>
      queue.land(id, () => {
        if (wanted) landed.push(id);
        return wanted;
      }),
    glide: () => {
      gliding = true;
    },
    arrive: () => {
      gliding = false;
      const fn = onStill;
      onStill = null;
      fn?.();
    },
    paint: (after = 16) => {
      clock += after;
      const fn = onPaint;
      onPaint = null;
      fn?.();
    },
  };
}

describe('live landing queue', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup({ active: 0, hidden: 2 });
  });

  test('a lone thread lands once the click that asked for it is painted', async () => {
    const landing = t.land('a');
    expect(t.landed).toEqual([]);
    t.paint();
    expect(t.landed).toEqual(['a']);
    expect(await landing).toBe(true);
  });

  test('leaves a painted frame between two threads', () => {
    void t.land('a');
    void t.land('b');
    void t.land('c');
    t.paint();
    expect(t.landed).toEqual(['a']);
    t.paint();
    expect(t.landed).toEqual(['a', 'b']);
    t.paint();
    expect(t.landed).toEqual(['a', 'b', 'c']);
    expect(t.waits).toEqual([16, 32, 48]);
  });

  test('lands the active thread, then those in view, then the ones out of it', () => {
    for (const id of ['first', 'hidden', 'b', 'active', 'c']) void t.land(id);
    for (let i = 0; i < 5; i++) t.paint();
    expect(t.landed).toEqual(['active', 'first', 'b', 'c', 'hidden']);
  });

  test('a column selected while it waits goes first', () => {
    for (const id of ['first', 'b', 'c']) void t.land(id);
    t.paint();
    t.ranks.c = 0;
    t.paint();
    expect(t.landed).toEqual(['first', 'c']);
  });

  test('a thread nobody wants any more takes no frame', async () => {
    void t.land('a');
    const dropped = t.land('gone', false);
    void t.land('b');
    t.paint();
    t.paint();
    expect(t.landed).toEqual(['a', 'b']);
    expect(await dropped).toBe(false);
  });

  test('a landing that throws does not stop the ones behind it', async () => {
    void t.land('a');
    const failed = t.queue.land('broken', () => {
      throw new Error('boom');
    });
    void t.land('b');
    t.paint();
    t.paint();
    expect(t.landed).toEqual(['a', 'b']);
    await expect(failed).rejects.toThrow('boom');
  });

  test('no thread lands while the grid glides', () => {
    void t.land('a');
    void t.land('b');
    t.glide();
    t.paint();
    expect(t.landed).toEqual([]);
    expect(t.queue.isWaiting('a')).toBe(true);
    t.arrive();
    expect(t.landed).toEqual(['a']);
    t.paint();
    expect(t.landed).toEqual(['a', 'b']);
  });

  test('work for later runs once every thread landed and the last one is painted', () => {
    const ran: string[] = [];
    void t.land('a');
    void t.land('b');
    t.queue.whenIdle(() => ran.push('kept'));
    t.queue.whenIdle(() => ran.push('cancelled'))();
    t.paint();
    t.paint();
    expect(t.landed).toEqual(['a', 'b']);
    expect(ran).toEqual([]);
    t.paint();
    expect(ran).toEqual(['kept']);
    // Nothing waits any more: at once.
    t.queue.whenIdle(() => ran.push('later'));
    expect(ran).toEqual(['kept', 'later']);
  });

  test('a last thread nobody wants does not hold the work for later', () => {
    const ran: string[] = [];
    void t.land('gone', false);
    t.queue.whenIdle(() => ran.push('kept'));
    t.paint();
    expect(ran).toEqual(['kept']);
  });

  test('knows which threads wait', () => {
    void t.land('a');
    void t.land('b');
    expect(t.queue.isWaiting('a')).toBe(true);
    t.paint();
    expect(t.queue.isWaiting('a')).toBe(false);
    expect(t.queue.isWaiting('b')).toBe(true);
    t.paint();
    expect(t.queue.isWaiting('b')).toBe(false);
  });
});
