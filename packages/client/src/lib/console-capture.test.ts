import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const original = { debug: vi.fn() };
mock.module('@abbacchio/browser-transport', () => ({ getOriginalConsole: () => original }));

const { keepHotUpdatesLocal } = await import('./console-capture');

describe('keepHotUpdatesLocal', () => {
  const before = console.debug;
  const captured = vi.fn();
  let stop: () => void;

  beforeEach(() => {
    captured.mockClear();
    original.debug.mockClear();
    console.debug = captured;
    stop = keepHotUpdatesLocal();
  });
  afterEach(() => {
    console.debug = before;
  });

  test('hot-reload lines reach the DevTools console only', () => {
    console.debug('[vite]', 'hot updated: /src/App.tsx');
    console.debug('[vite] css hot updated: /src/globals.css');
    expect(captured).not.toHaveBeenCalled();
    expect(original.debug.mock.calls).toEqual([
      ['[vite]', 'hot updated: /src/App.tsx'],
      ['[vite] css hot updated: /src/globals.css'],
    ]);
  });

  test('every other debug line is still captured', () => {
    console.debug('[vite] connected.');
    console.debug('hot updated: something of ours', { a: 1 });
    expect(captured.mock.calls).toEqual([
      ['[vite] connected.'],
      ['hot updated: something of ours', { a: 1 }],
    ]);
  });

  test('stopping puts the captured method back, unless the capture already ended', () => {
    stop();
    expect(console.debug).toBe(captured);

    stop = keepHotUpdatesLocal();
    console.debug = before;
    stop();
    expect(console.debug).toBe(before);
  });
});
