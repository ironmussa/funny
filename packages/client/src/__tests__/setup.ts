import '@testing-library/jest-dom';
import { afterAll, afterEach, beforeEach, vi } from 'bun:test';

import { cleanup, configure } from '@testing-library/react';

// `findBy*` / `waitFor` give up after 1 s by default. Under `bun test --parallel`
// (the pre-push hook) a loaded machine runs past that, and a different file fails
// each time (EditFileCard's diff loads took 1.3 s). A wait that succeeds returns
// as soon as it does, so only a test that would fail anyway waits longer.
configure({ asyncUtilTimeout: 5_000 });

// These tests need one global per test file: `mock.module` replaces a module for
// the whole process, so in a shared run a file sees the mocks of the files before
// it and fails for reasons that are not its own (11 of 134 tests in one such run).
// `bun test --parallel` (the package's `test` script) and `bun test --isolate` give
// each file a fresh global, where this preload runs again. bunfig cannot turn
// isolation on, so a plain `bun test a.test.ts b.test.ts` is stopped here instead.
const testFilesInThisGlobal = new Set<string>();
beforeEach(() => {
  testFilesInThisGlobal.add(Bun.main);
  if (testFilesInThisGlobal.size > 1) {
    throw new Error(
      'Several client test files share one global, so their mock.module calls leak into each other. ' +
        'Run them with `bun test --isolate <files>` or `bun run test` (which uses --parallel).',
    );
  }
});

// Polyfill requestIdleCallback / cancelIdleCallback (not in jsdom). Backed by a
// near-zero setTimeout so idle-deferred work (sidebar git status, MCP server
// listing, external-session sync) runs deterministically under both real and
// fake timers in tests, exercising the same code path as the browser.
if (typeof globalThis.requestIdleCallback === 'undefined') {
  const idleTimers = new Map<number, ReturnType<typeof setTimeout>>();
  let nextIdleId = 1;
  globalThis.requestIdleCallback = (cb: IdleRequestCallback): number => {
    const id = nextIdleId++;
    const timer = setTimeout(() => {
      idleTimers.delete(id);
      // A callback queued just before the test environment tears down (e.g.
      // TanStack DB's idle GC of a live query) must not run without a window.
      if (typeof window === 'undefined') return;
      cb({ didTimeout: false, timeRemaining: () => 0 });
    }, 1);
    idleTimers.set(id, timer);
    return id;
  };
  globalThis.cancelIdleCallback = (id: number): void => {
    clearTimeout(idleTimers.get(id));
    idleTimers.delete(id);
  };
}

// Mock ResizeObserver (not available in jsdom/happy-dom)
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom has no canvas: its getContext() logs "Not implemented" and returns
// null. Callers (VirtualDiff's width measurement, pretext warmup, Mermaid
// export) already handle a null context, so return it without the error.
HTMLCanvasElement.prototype.getContext = () => null;

// Polyfill Element.prototype.getAnimations (not in jsdom; used by Base UI popups/transitions)
if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
  Element.prototype.getAnimations = () => [];
}

// jsdom's EventTarget.addEventListener rejects Bun's global AbortSignal (Base UI passes
// `new AbortController().signal` in ContextMenuTrigger etc.). Bridge `options.signal` manually
// when native addEventListener rejects it.
if (typeof EventTarget !== 'undefined') {
  const origAddEventListener = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function patchedAddEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (options && typeof options === 'object' && options.signal) {
      const { signal, ...rest } = options;
      if (signal.aborted) return;
      origAddEventListener.call(this, type, listener, rest);
      signal.addEventListener(
        'abort',
        () => {
          this.removeEventListener(type, listener, rest);
        },
        { once: true },
      );
      return;
    }
    return origAddEventListener.call(this, type, listener, options);
  };
}

// Mock window.matchMedia (used by settings-store, main.tsx)
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  // Tests replace it (stubGlobal, defineProperty) for other queries.
  configurable: true,
  value: (query: string) => ({
    matches: query === '(prefers-color-scheme: dark)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

// Unmount what each test rendered, as @testing-library/react does on its own
// under vitest's globals.
afterEach(() => {
  cleanup();
});

// Radix FocusScope dispatches a CustomEvent from a setTimeout(0) when it
// unmounts. On a loaded machine that timer can outlive the file's jsdom
// environment and throw "parameter 1 is not of type 'Event'" as an unhandled
// error, failing the run even though every test passed. Unmount what is left
// and let pending zero-delay timers run while the window still exists.
afterAll(async () => {
  vi.useRealTimers();
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 10));
});
