import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

// Window events must go through jsdom (see the helper).
import { runAllTimersAsync } from '@funny/test-kit';

const loaded: string[] = [];

mock.module('@/components/CommandPalette', () => {
  loaded.push('command-palette');
  return { CommandPalette: () => null };
});
mock.module('@/components/FileSearchDialog', () => {
  loaded.push('file-search');
  return { FileSearchDialog: () => null };
});
mock.module('@/components/ThreadSearchDialog', () => {
  loaded.push('thread-search');
  return { ThreadSearchDialog: () => null };
});
mock.module('@/components/TextSearchDialog', () => {
  loaded.push('text-search');
  return { TextSearchDialog: () => null };
});

import { scheduleShortcutTargetPreloads } from '@/platform/shortcut-target-preloads';

describe('scheduleShortcutTargetPreloads', () => {
  const realRequestIdleCallback = globalThis.requestIdleCallback;

  beforeEach(() => {
    vi.useFakeTimers();
    // The DOM environment has a real requestIdleCallback that fake timers do
    // not drive: run idle work as a (fake) timer instead.
    globalThis.requestIdleCallback = (callback) =>
      Number(setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 50 }), 0));
  });

  afterEach(() => {
    globalThis.requestIdleCallback = realRequestIdleCallback;
    vi.useRealTimers();
  });

  test('warms shortcut targets sequentially during idle time', async () => {
    scheduleShortcutTargetPreloads();

    expect(loaded).toEqual([]);
    window.dispatchEvent(new Event('load'));
    await runAllTimersAsync();
    // Each dynamic import settles after more than a few microtasks: wait on
    // real time for the sequential chain the idle callback started.
    vi.useRealTimers();
    for (let i = 0; i < 100 && loaded.length < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }

    expect(loaded).toEqual(['command-palette', 'file-search', 'thread-search', 'text-search']);
  });
});
