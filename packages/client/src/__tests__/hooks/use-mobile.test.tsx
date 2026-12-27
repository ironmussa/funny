import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, renderHook } from '@testing-library/react';

import { MOBILE_QUERY, useIsMobile } from '@/hooks/use-mobile';

describe('useIsMobile', () => {
  let matches: boolean;
  let listeners: Set<() => void>;

  afterEach(() => {
    unstubAllGlobals();
  });

  beforeEach(() => {
    matches = false;
    listeners = new Set();
    stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches,
        media: query,
        onchange: null,
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
  });

  it('tracks the mobile media query and unsubscribes on unmount', () => {
    const { result, unmount } = renderHook(() => useIsMobile());

    expect(result.current).toBe(false);
    expect(window.matchMedia).toHaveBeenCalledWith(MOBILE_QUERY);
    expect(listeners).toHaveLength(1);

    act(() => {
      matches = true;
      listeners.forEach((listener) => listener());
    });

    expect(result.current).toBe(true);

    unmount();
    expect(listeners).toHaveLength(0);
  });
});

/** Whether a screen matches a media query made of `max-*`, `hover` and `pointer` features. */
function matchesScreen(
  query: string,
  screen: { width: number; height: number; touch: boolean },
): boolean {
  const holds = (feature: string) => {
    const [name, value] = feature
      .replace(/[()]/g, '')
      .split(':')
      .map((part) => part.trim());
    if (name === 'max-width') return screen.width <= Number.parseInt(value);
    if (name === 'max-height') return screen.height <= Number.parseInt(value);
    if (name === 'hover') return value === (screen.touch ? 'none' : 'hover');
    if (name === 'pointer') return value === (screen.touch ? 'coarse' : 'fine');
    throw new Error(`Feature the test does not know: ${name}`);
  };
  return query.split(',').some((part) => part.split(' and ').every(holds));
}

describe('MOBILE_QUERY', () => {
  it.each([
    ['a phone', { width: 390, height: 844, touch: true }, true],
    ['a phone on its side', { width: 844, height: 390, touch: true }, true],
    ['the largest phone on its side', { width: 956, height: 440, touch: true }, true],
    ['a narrow desktop window', { width: 700, height: 900, touch: false }, true],
    ['a short desktop window', { width: 1200, height: 390, touch: false }, false],
    ['a tablet', { width: 820, height: 1180, touch: true }, false],
    ['a tablet on its side', { width: 1180, height: 820, touch: true }, false],
    ['a small tablet on its side', { width: 960, height: 600, touch: true }, false],
  ])('%s', (_name, screen, mobile) => {
    expect(matchesScreen(MOBILE_QUERY, screen)).toBe(mobile);
  });
});
