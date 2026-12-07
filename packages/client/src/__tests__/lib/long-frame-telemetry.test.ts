import { describe, expect, test } from 'bun:test';

import {
  createWindowLimiter,
  isFeltLongFrame,
  summarizeLongFrame,
} from '@/lib/long-frame-telemetry';

describe('summarizeLongFrame', () => {
  test('a frame spent in scripts names the longest one', () => {
    const summary = summarizeLongFrame(
      {
        startTime: 1000,
        duration: 300,
        blockingDuration: 250,
        styleAndLayoutStart: 1280,
        scripts: [
          { duration: 40, invoker: 'TimerHandler:setTimeout', sourceURL: 'https://x/a.js' },
          {
            duration: 220,
            invoker: 'DIV.onpointerenter',
            sourceFunctionName: 'prefetch',
            sourceURL: 'https://localhost:5173/src/components/sidebar/ThreadItem.tsx?t=17',
            forcedStyleAndLayoutDuration: 30,
          },
        ],
      },
      '/kanban',
    );

    expect(summary.durationMs).toBe(300);
    expect(summary.attributes).toEqual({
      dominant: 'script',
      view: 'kanban',
      script_ms: '260',
      style_layout_ms: '20',
      forced_layout_ms: '30',
      blocking_ms: '250',
      invoker: 'DIV.onpointerenter',
      fn: 'prefetch',
      src: 'ThreadItem.tsx',
    });
  });

  test('a frame spent in the style and layout pass says so', () => {
    const summary = summarizeLongFrame(
      { startTime: 0, duration: 400, styleAndLayoutStart: 50, scripts: [{ duration: 20 }] },
      '/',
    );

    expect(summary.attributes.dominant).toBe('style-layout');
    expect(summary.attributes.style_layout_ms).toBe('350');
    expect(summary.attributes.view).toBe('threads');
  });

  test('a frame that rendered nothing and ran no script is "other"', () => {
    const summary = summarizeLongFrame(
      { startTime: 0, duration: 150, styleAndLayoutStart: 0 },
      '/',
    );

    expect(summary.attributes.dominant).toBe('other');
    expect(summary.attributes.style_layout_ms).toBe('0');
    expect(summary.attributes.src).toBe('');
  });
});

describe('isFeltLongFrame', () => {
  test('a long frame that blocked the main thread is reported', () => {
    expect(isFeltLongFrame({ startTime: 0, duration: 300, blockingDuration: 250 })).toBe(true);
  });

  test('a frame under 100 ms is not', () => {
    expect(isFeltLongFrame({ startTime: 0, duration: 99, blockingDuration: 49 })).toBe(false);
  });

  // A covered or background window presents its frames late with the main
  // thread free: about one such sample a second from an idle window.
  test('a frame that only waited to be presented is not', () => {
    expect(isFeltLongFrame({ startTime: 0, duration: 400, blockingDuration: 0 })).toBe(false);
    expect(isFeltLongFrame({ startTime: 0, duration: 400 })).toBe(false);
  });

  test('a tab that slept is not a frame of an hour and a half', () => {
    expect(
      isFeltLongFrame({ startTime: 0, duration: 5_515_403, blockingDuration: 5_515_353 }),
    ).toBe(false);
  });
});

describe('createWindowLimiter', () => {
  test('refuses calls over the limit until the window ends', () => {
    let now = 0;
    const allow = createWindowLimiter(2, 1000, () => now);

    expect([allow(), allow(), allow()]).toEqual([true, true, false]);
    now = 999;
    expect(allow()).toBe(false);
    now = 1000;
    expect(allow()).toBe(true);
  });
});
