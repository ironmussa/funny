import { describe, expect, test } from 'bun:test';

import {
  createWindowLimiter,
  inputOfFrame,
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
      forced_invoker: 'DIV.onpointerenter',
      forced_fn: 'prefetch',
      forced_src: 'ThreadItem.tsx',
      target: '',
    });
  });

  test('names the script that forced the most layout, even when it is not the longest', () => {
    const summary = summarizeLongFrame(
      {
        startTime: 0,
        duration: 250,
        blockingDuration: 200,
        scripts: [
          { duration: 150, invoker: 'MessagePort.onmessage', sourceURL: 'https://x/react-dom.js' },
          {
            duration: 60,
            invoker: 'DIV.onscroll',
            sourceFunctionName: 'measureElement',
            sourceURL: 'https://x/@tanstack_react-virtual.js?v=1',
            forcedStyleAndLayoutDuration: 40,
          },
          { duration: 20, sourceURL: 'https://x/b.js', forcedStyleAndLayoutDuration: 5 },
        ],
      },
      '/',
    );

    expect(summary.attributes.src).toBe('react-dom.js');
    expect(summary.attributes.forced_layout_ms).toBe('45');
    expect(summary.attributes.forced_invoker).toBe('DIV.onscroll');
    expect(summary.attributes.forced_fn).toBe('measureElement');
    expect(summary.attributes.forced_src).toBe('@tanstack_react-virtual.js');
  });

  test('a frame that forced no layout names no forcing script', () => {
    const summary = summarizeLongFrame(
      { startTime: 0, duration: 200, scripts: [{ duration: 180, sourceURL: 'https://x/a.js' }] },
      '/',
    );

    expect(summary.attributes.forced_src).toBe('');
    expect(summary.attributes.forced_fn).toBe('');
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

describe('inputOfFrame', () => {
  const frame = { startTime: 1000, duration: 300 };

  test('an input made just before or during the frame is the one it handled', () => {
    expect(inputOfFrame(frame, { at: 980, target: 'sidebar-thread' })).toBe('sidebar-thread');
    expect(inputOfFrame(frame, { at: 1200, target: 'sidebar-thread' })).toBe('sidebar-thread');
  });

  test('an older or later input, or none, names nothing', () => {
    expect(inputOfFrame(frame, { at: 500, target: 'sidebar-thread' })).toBe('');
    expect(inputOfFrame(frame, { at: 1400, target: 'sidebar-thread' })).toBe('');
    expect(inputOfFrame(frame, null)).toBe('');
  });

  test('the summary carries the target, empty when the frame handled no input', () => {
    expect(summarizeLongFrame(frame, '/', 'review-commit').attributes.target).toBe('review-commit');
    expect(summarizeLongFrame(frame, '/').attributes.target).toBe('');
  });
});
