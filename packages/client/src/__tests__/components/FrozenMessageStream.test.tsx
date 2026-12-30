import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, render } from '@testing-library/react';
import { createRef } from 'react';

import type { MessageStreamHandle } from '@/components/thread/message-stream-types';

import { buildIntersectionEntry, expectInstance } from '../helpers/builders-components';
import { mockT } from '../helpers/mock-i18n';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/lib/telemetry', () => ({
  metric: () => {},
  startSpan: () => ({ end: () => {} }),
}));

mock.module('@/components/thread/FrozenMessageList', () => ({
  FrozenMessageList: () => <div data-testid="frozen-message-list-mock" />,
}));

mock.module('@/components/thread/MessageStreamStatusTail', () => ({
  MessageStreamStatusTail: () => null,
}));

// Imported after the mocks, which bun does not hoist.
const { FrozenMessageStream } = await import('@/components/thread/FrozenMessageStream');

// Controllable IntersectionObserver: record instances so tests can fire
// intersection for a specific sentinel target.
const observers: { cb: IntersectionObserverCallback; targets: Element[]; self: any }[] = [];
class MockIntersectionObserver {
  cb: IntersectionObserverCallback;
  targets: Element[] = [];
  constructor(cb: IntersectionObserverCallback) {
    this.cb = cb;
    observers.push({ cb, targets: this.targets, self: this });
  }
  observe(el: Element) {
    this.targets.push(el);
  }
  unobserve() {}
  disconnect() {}
}

function fireIntersect(target: Element | null) {
  if (!target) throw new Error('no target');
  for (const o of observers) {
    if (o.targets.includes(target)) {
      o.cb([buildIntersectionEntry({ target, isIntersecting: true })], o.self);
    }
  }
}

function baseProps(
  overrides: Partial<Parameters<typeof FrozenMessageStream>[0]> = {},
): Parameters<typeof FrozenMessageStream>[0] {
  return {
    threadId: 't1',
    status: 'idle',
    messages: [
      { id: 'u1', threadId: 't1', role: 'user', content: 'hi', timestamp: '2026-01-01T00:00:00Z' },
    ],
    onSend: () => {},
    ...overrides,
  };
}

describe('FrozenMessageStream infinite scroll', () => {
  beforeEach(() => {
    observers.length = 0;
    stubGlobal('IntersectionObserver', MockIntersectionObserver);
    window.localStorage.clear();
  });
  afterEach(() => {
    unstubAllGlobals();
  });

  test('renders both sentinels when there is older and newer history', () => {
    const { getByTestId } = render(
      <FrozenMessageStream
        {...baseProps({
          pagination: {
            hasMore: true,
            hasMoreAfter: true,
            loadingMore: false,
            load: () => {},
            loadAfter: () => {},
          },
        })}
      />,
    );
    expect(getByTestId('frozen-top-sentinel')).toBeTruthy();
    expect(getByTestId('frozen-bottom-sentinel')).toBeTruthy();
    expect(getByTestId('frozen-message-list-mock')).toBeTruthy();
  });

  test('top sentinel loads older, bottom sentinel loads newer', () => {
    const load = vi.fn();
    const loadAfter = vi.fn();
    const { getByTestId } = render(
      <FrozenMessageStream
        {...baseProps({
          pagination: { hasMore: true, hasMoreAfter: true, loadingMore: false, load, loadAfter },
        })}
      />,
    );

    act(() => fireIntersect(getByTestId('frozen-top-sentinel')));
    expect(load).toHaveBeenCalledTimes(1);
    expect(loadAfter).not.toHaveBeenCalled();

    act(() => fireIntersect(getByTestId('frozen-bottom-sentinel')));
    expect(loadAfter).toHaveBeenCalledTimes(1);
  });

  test('does not load while a page is already loading', () => {
    const load = vi.fn();
    const { getByTestId } = render(
      <FrozenMessageStream
        {...baseProps({
          pagination: {
            hasMore: true,
            hasMoreAfter: false,
            loadingMore: true,
            load,
            loadAfter: () => {},
          },
        })}
      />,
    );
    act(() => fireIntersect(getByTestId('frozen-top-sentinel')));
    expect(load).not.toHaveBeenCalled();
  });

  test('the first row starts at the offset a user card sticks at', () => {
    // FrozenMessageList sticks a user card at `top-2`. With more space above the
    // first row, the first card moved up when the list began to scroll.
    const { getByTestId } = render(
      <FrozenMessageStream
        {...baseProps({
          pagination: { hasMore: false, hasMoreAfter: false, loadingMore: false, load: vi.fn() },
        })}
      />,
    );
    const list = getByTestId('frozen-message-list-mock');
    const stack = list.parentElement?.parentElement;
    expect(stack).toHaveClass('pt-2');
    expect(stack?.className).not.toMatch(/\w+:pt-/);
    // The stack spaces its children: the sentinel must not be one of them.
    expect(stack?.firstElementChild).toBe(list.parentElement);
  });

  test('omits the top sentinel entirely when there is no pagination', () => {
    const { queryByTestId } = render(<FrozenMessageStream {...baseProps()} />);
    expect(queryByTestId('frozen-top-sentinel')).toBeNull();
    expect(queryByTestId('frozen-bottom-sentinel')).toBeNull();
  });

  test('exposes a scrollToBottom handle that pins the viewport', () => {
    const ref = createRef<MessageStreamHandle>();
    const { container } = render(<FrozenMessageStream {...baseProps({ ref })} />);
    const viewport = expectInstance(container.firstElementChild, HTMLDivElement);
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => 5000 });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, get: () => 500 });

    act(() => ref.current!.scrollToBottom());
    expect(viewport.scrollTop).toBe(5000);
  });

  test('scrollToBottom jumps straight to the latest page when hasMoreAfter is true', () => {
    const ref = createRef<MessageStreamHandle>();
    const jumpToLatest = vi.fn();
    const { container } = render(
      <FrozenMessageStream
        {...baseProps({
          ref,
          pagination: {
            hasMore: true,
            hasMoreAfter: true,
            loadingMore: false,
            load: () => {},
            loadAfter: () => {},
            jumpToLatest,
          },
        })}
      />,
    );
    const viewport = expectInstance(container.firstElementChild, HTMLDivElement);
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, get: () => 5000 });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, get: () => 500 });

    act(() => ref.current!.scrollToBottom());
    expect(jumpToLatest).toHaveBeenCalledTimes(1);
    expect(viewport.scrollTop).toBe(5000);
  });

  test('scrollToBottom stays pinned when bottom rows expand before ResizeObserver runs', () => {
    const ref = createRef<MessageStreamHandle>();
    const { container } = render(<FrozenMessageStream {...baseProps({ ref })} />);
    const viewport = expectInstance(container.firstElementChild, HTMLDivElement);
    const size = { scrollHeight: 5000 };
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      get: () => size.scrollHeight,
    });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, get: () => 500 });

    act(() => ref.current!.scrollToBottom());
    expect(viewport.scrollTop).toBe(5000);

    // Bottom rows expand after scrolling into view, firing a layout scroll event
    // without user input: the viewport must re-pin to the new bottom.
    size.scrollHeight = 7200;
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(viewport.scrollTop).toBe(7200);
  });

  describe('sticky bottom', () => {
    const resizeCallbacks: ((entries?: unknown[]) => void)[] = [];
    class MockResizeObserver {
      constructor(cb: (entries?: unknown[]) => void) {
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }

    function renderWithViewport() {
      resizeCallbacks.length = 0;
      stubGlobal('ResizeObserver', MockResizeObserver);
      const { container } = render(<FrozenMessageStream {...baseProps()} />);
      const viewport = expectInstance(container.firstElementChild, HTMLDivElement);
      const size = { scrollHeight: 5000 };
      Object.defineProperty(viewport, 'scrollHeight', {
        configurable: true,
        get: () => size.scrollHeight,
      });
      Object.defineProperty(viewport, 'clientHeight', { configurable: true, get: () => 500 });
      const grow = (scrollHeight: number) => {
        size.scrollHeight = scrollHeight;
        act(() => resizeCallbacks.forEach((cb) => cb()));
      };
      return { viewport, size, grow };
    }

    test('follows content that grows without a new message (tool output, an image)', () => {
      const { viewport, grow } = renderWithViewport();
      grow(6200);
      expect(viewport.scrollTop).toBe(6200);
    });

    // Regression: the text shook by up to a pixel while a thread opened, as rows
    // of fractional height mounted out of view above it.
    test('keeps the content ending on a whole pixel while it is pinned', () => {
      const { viewport } = renderWithViewport();
      const content = expectInstance(viewport.querySelector('.max-w-3xl'), HTMLDivElement);
      const measure = (blockSize: number) =>
        act(() => resizeCallbacks.forEach((cb) => cb([{ borderBoxSize: [{ blockSize }] }])));
      measure(5000.25);
      expect(content.style.marginTop).toBe('0.75px');
      measure(5100);
      expect(content.style.marginTop).toBe('0px');
    });

    // Regression: the prompt moved by a pixel when the scroll reached the bottom.
    test('ends the scroll on a whole pixel also while the user is scrolled up', () => {
      const { viewport, grow } = renderWithViewport();
      grow(5000);
      act(() => {
        viewport.dispatchEvent(new Event('wheel'));
        viewport.scrollTop = 1000;
        viewport.dispatchEvent(new Event('scroll'));
      });
      const content = expectInstance(viewport.querySelector('.max-w-3xl'), HTMLDivElement);
      const dock = viewport.lastElementChild;
      const spacer = expectInstance(dock?.previousElementSibling, HTMLDivElement);
      act(() =>
        resizeCallbacks.forEach((cb) =>
          cb([
            { target: content, borderBoxSize: [{ blockSize: 5000.25 }] },
            { target: dock, borderBoxSize: [{ blockSize: 150.25 }] },
          ]),
        ),
      );
      expect(content.style.marginTop).toBe('0px');
      expect(spacer.style.minHeight).toBe('0.5px');
      expect(viewport.scrollTop).toBe(1000);
    });

    test('leaves the position alone once the user scrolled up', () => {
      const { viewport, grow } = renderWithViewport();
      grow(5000);
      viewport.scrollTop = 1000;
      act(() => {
        viewport.dispatchEvent(new Event('scroll'));
      });
      grow(6200);
      expect(viewport.scrollTop).toBe(1000);
    });

    const scrollTo = (viewport: HTMLDivElement, top: number, input: boolean) => {
      act(() => {
        if (input) viewport.dispatchEvent(new Event('wheel'));
        viewport.scrollTop = top;
        viewport.dispatchEvent(new Event('scroll'));
      });
    };

    test('one wheel notch up, inside the sticky threshold, releases the pin', () => {
      const { viewport, grow } = renderWithViewport();
      scrollTo(viewport, 4500, false);
      // 40px from the bottom: closer than STICKY_BOTTOM_THRESHOLD_PX.
      scrollTo(viewport, 4460, true);
      grow(6200);
      expect(viewport.scrollTop).toBe(4460);
    });

    test('a small upward move with no input behind it keeps the pin', () => {
      const { viewport, grow } = renderWithViewport();
      scrollTo(viewport, 4500, false);
      scrollTo(viewport, 4460, false);
      grow(6200);
      expect(viewport.scrollTop).toBe(6200);
    });

    // Regression: a grid column stopped following its thread while the user
    // worked in another one.
    test('content that grows before the scroll event of the last pin keeps the pin', () => {
      const { viewport, size, grow } = renderWithViewport();
      grow(5000);
      size.scrollHeight = 5600;
      act(() => {
        viewport.dispatchEvent(new Event('scroll'));
      });
      grow(6200);
      expect(viewport.scrollTop).toBe(6200);
    });

    test('typing outside the stream does not release the pin', () => {
      const { viewport, grow } = renderWithViewport();
      scrollTo(viewport, 4500, false);
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      });
      scrollTo(viewport, 4460, false);
      grow(6200);
      expect(viewport.scrollTop).toBe(6200);
    });

    test('the nudge of a column that comes back on screen keeps the pin', () => {
      const { viewport, size, grow } = renderWithViewport();
      scrollTo(viewport, 4500, false);
      size.scrollHeight = 5600;
      scrollTo(viewport, 4499, false);
      grow(5600);
      expect(viewport.scrollTop).toBe(5600);
    });

    test('scrolling back down inside the threshold pins again', () => {
      const { viewport, grow } = renderWithViewport();
      scrollTo(viewport, 4500, false);
      scrollTo(viewport, 4440, true);
      scrollTo(viewport, 4470, true);
      grow(6200);
      expect(viewport.scrollTop).toBe(6200);
    });
  });
});
