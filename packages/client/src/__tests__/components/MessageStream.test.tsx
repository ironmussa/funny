import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  mock,
  setDefaultTimeout,
} from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

import type { MessageStreamProps } from '@/components/thread/MessageStream';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  loadThreadScrollFetchOptions,
  loadThreadScrollPosition,
  resetThreadScrollPositionForTests,
  saveThreadScrollPosition,
} from '@/lib/thread-scroll-position';

import { buildRect, expectInstance } from '../helpers/builders-components';
import { mockT } from '../helpers/mock-i18n';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

mock.module('react-i18next', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => mockT(i18nKey),
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/hooks/use-pretext', () => ({
  getCachedPrepared: () => null,
  isPretextReady: () => false,
  layoutSync: () => ({ height: 0 }),
  prepareBatch: () => {},
  makeProseFont: () => '14px sans-serif',
  makeMonoFont: () => '14px monospace',
  preloadPretext: () => {},
  ensurePretextLoaded: () => new Promise(() => {}),
}));

mock.module('@/components/thread/MessageContent', () => ({
  MessageContent: ({ content }: { content: string }) => <div>{content}</div>,
  CopyButton: () => null,
}));

mock.module('@/components/thread/UserMessageCard', () => ({
  UserMessageCard: ({ content }: { content: string }) => <div>{content}</div>,
}));

mock.module('@/components/thread/AgentStatusCards', () => ({
  AgentResultCard: () => null,
  AgentInterruptedCard: ({ onContinue }: { onContinue: () => void }) => (
    <button type="button" onClick={onContinue}>
      Continue
    </button>
  ),
  AgentStoppedCard: () => null,
}));

mock.module('@/components/D4CAnimation', () => ({
  D4CAnimation: () => null,
}));

// Imported after the mocks, which bun does not hoist.
const { MessageStream } = await import('@/components/thread/MessageStream');

/**
 * jsdom lays nothing out, so the tests that scroll place the list themselves:
 * its rows and the spacers of the rows it did not mount are one flow, each as
 * high as below, in a viewport that clamps its scroll offset like a browser,
 * and like one (`overflow-anchor`) keeps the first row in view in its place when
 * the content above it changes height, except at the very top of the scroll.
 */
const VIEWPORT_HEIGHT = 500;
const ROW_GAP = 8;
/** The height of every mounted row; a test changes it to stand for a new layout. */
let rowHeight = 100;

const BLOCKS = '[data-virtual-row-key], [data-unmounted-rows]';

function blockHeight(block: HTMLElement): number {
  return block.dataset.unmountedRows === undefined
    ? rowHeight
    : Number.parseFloat(block.style.getPropertyValue('--unmounted-rows-height'));
}

const isViewport = (el: Element) => el.classList.contains('overflow-y-auto');

interface Block {
  element: HTMLElement;
  /** Where it starts in the scrolled content. */
  top: number;
  bottom: number;
}

function layOut(container: Element): Block[] {
  let top = 0;
  return [...container.querySelectorAll<HTMLElement>(BLOCKS)].map((element) => {
    const block = { element, top, bottom: top + blockHeight(element) };
    top = block.bottom + ROW_GAP;
    return block;
  });
}

const contentHeight = (viewport: Element) => layOut(viewport).at(-1)?.bottom ?? 0;

/** The box of a row, a section or the list, from the viewport's top; empty for the rest. */
function flowRect(el: HTMLElement): DOMRect {
  const viewport = el.closest('.overflow-y-auto');
  if (!viewport || viewport === el) return buildRect({ bottom: VIEWPORT_HEIGHT });
  const inside = layOut(viewport).filter(({ element }) => el.contains(element));
  const [first, last] = [inside[0], inside.at(-1)];
  if (!first || !last) return buildRect();
  const top = first.top - viewport.scrollTop;
  const bottom = last.bottom - viewport.scrollTop;
  return buildRect({ top, bottom, height: bottom - top });
}

interface ScrollState {
  offset: number;
  /** The row the browser holds in place, and where it started when it was picked. */
  anchor?: { row: HTMLElement; top: number };
}

function pickAnchor(blocks: Block[], offset: number): ScrollState['anchor'] {
  const first = blocks.find(
    ({ element, bottom }) =>
      bottom > offset &&
      element.dataset.unmountedRows === undefined &&
      // A stuck header is never the anchor.
      element.dataset.sectionMsgId === undefined,
  );
  return first && { row: first.element, top: first.top };
}

const LAYOUT_PROPERTIES = ['scrollTop', 'scrollHeight', 'clientHeight', 'offsetHeight'] as const;
let restoreLayout: () => void = () => {};

function installLayout() {
  const proto = HTMLElement.prototype;
  const original = LAYOUT_PROPERTIES.map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  const states = new WeakMap<Element, ScrollState>();
  const scrollTo = (el: Element, value: number, blocks = layOut(el)) => {
    const max = Math.max(0, (blocks.at(-1)?.bottom ?? 0) - VIEWPORT_HEIGHT);
    const offset = Math.min(max, Math.max(0, value));
    states.set(el, { offset, anchor: pickAnchor(blocks, offset) });
    return offset;
  };
  const currentOffset = (el: Element) => {
    if (!isViewport(el)) return 0;
    const { offset, anchor } = states.get(el) ?? { offset: 0 };
    const blocks = layOut(el);
    const held = offset > 0 && blocks.find(({ element }) => element === anchor?.row);
    return scrollTo(el, held && anchor ? offset + held.top - anchor.top : offset, blocks);
  };
  const define = (
    name: (typeof LAYOUT_PROPERTIES)[number],
    get: (el: HTMLElement) => number,
    set?: (el: HTMLElement, value: number) => void,
  ) =>
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        return get(this);
      },
      set(this: HTMLElement, value: number) {
        set?.(this, value);
      },
    });
  define('scrollTop', currentOffset, (el, value) => scrollTo(el, value));
  define('scrollHeight', (el) => (isViewport(el) ? contentHeight(el) : 0));
  define('clientHeight', (el) => (isViewport(el) ? VIEWPORT_HEIGHT : 0));
  define('offsetHeight', (el) => {
    if (isViewport(el)) return VIEWPORT_HEIGHT;
    return el.matches(BLOCKS) ? blockHeight(el) : 0;
  });
  const rects = vi.spyOn(proto, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return flowRect(this);
  });
  restoreLayout = () => {
    rects.mockRestore();
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(proto, name, descriptor);
      else Reflect.deleteProperty(proto, name);
    }
  };
}

class NoopIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const resizeObservers = new Set<ManualResizeObserver>();
class ManualResizeObserver {
  constructor(readonly callback: ResizeObserverCallback) {
    resizeObservers.add(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    resizeObservers.delete(this);
  }
}

/** The browser's part after a render: it reports the new sizes, and paints. */
function settle() {
  // Several times: the rows around the view are mounted a few at a time.
  for (let frame = 0; frame < 6; frame++) {
    act(() => {
      for (const observer of [...resizeObservers]) observer.callback([], observer);
      // Longer than the wait before a position is saved after a scroll.
      vi.advanceTimersByTime(200);
    });
  }
}

function makeMessages(threadId: string, from: number, to: number) {
  return Array.from({ length: to - from }, (_, i) => {
    const index = from + i;
    return {
      id: `${threadId}-${index}`,
      threadId,
      role: index % 10 === 0 ? 'user' : 'assistant',
      content: `${threadId} message ${index}`,
      timestamp: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
    };
  });
}

function stream(props: Partial<MessageStreamProps> = {}): ReactElement {
  return (
    <TooltipProvider>
      <MessageStream
        threadId="t1"
        status="idle"
        messages={makeMessages('t1', 0, 2)}
        onSend={() => {}}
        {...props}
      />
    </TooltipProvider>
  );
}

function renderStream(props: Partial<MessageStreamProps> = {}) {
  const view = render(stream(props));
  const viewport = expectInstance(view.container.firstElementChild, HTMLDivElement);
  settle();
  return {
    viewport,
    show: (next: Partial<MessageStreamProps>) => {
      view.rerender(stream(next));
      settle();
    },
    rerender: (next: Partial<MessageStreamProps>) => view.rerender(stream(next)),
  };
}

/** A scroll the user makes: input always comes before the scroll event. */
function userScroll(viewport: HTMLElement, top: number) {
  act(() => {
    viewport.dispatchEvent(new Event('wheel'));
    viewport.scrollTop = top;
    viewport.dispatchEvent(new Event('scroll'));
  });
}

const row = (viewport: HTMLElement, key: string) =>
  viewport.querySelector<HTMLElement>(`[data-virtual-row-key="${key}"]`);

/** How far below the viewport's top a mounted row starts. */
function offsetOf(viewport: HTMLElement, key: string): number {
  const el = row(viewport, key);
  if (!el) throw new Error(`Row ${key} is not mounted`);
  return el.getBoundingClientRect().top;
}

/** The row at the viewport's top (not a stuck header) and where it starts. */
function reading(viewport: HTMLElement) {
  const visible = [...viewport.querySelectorAll<HTMLElement>('[data-virtual-row-key]')].find(
    (el) => el.dataset.sectionMsgId === undefined && el.getBoundingClientRect().bottom > 0,
  );
  if (!visible) throw new Error('No visible row');
  return { key: visible.dataset.virtualRowKey!, offset: visible.getBoundingClientRect().top };
}

const atBottom = (viewport: HTMLElement) =>
  viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1;

beforeEach(() => {
  vi.useFakeTimers();
  rowHeight = 100;
  resizeObservers.clear();
  stubGlobal('IntersectionObserver', NoopIntersectionObserver);
  stubGlobal('ResizeObserver', ManualResizeObserver);
  stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0),
  );
  stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  window.localStorage.clear();
  resetThreadScrollPositionForTests();
  installLayout();
});

afterEach(() => {
  restoreLayout();
  vi.useRealTimers();
  unstubAllGlobals();
});

describe('MessageStream', () => {
  test('lets the browser anchor the scroll, and keeps overscroll inside the thread', () => {
    const { viewport } = renderStream();

    expect(viewport).toHaveClass('[overflow-anchor:auto]', 'overscroll-y-contain');
    expect(screen.getByTestId('frozen-message-list')).toBeInTheDocument();
  });

  test('top-aligns the conversation and pushes only the prompt dock to the bottom', () => {
    const { viewport } = renderStream();
    const children = [...viewport.children];

    expect(children[0]).not.toHaveClass('grow');
    expect(children.at(-2)).toHaveClass('grow');
    expect(children.at(-1)).toHaveClass('sticky');
  });

  test('starts directly with the messages, without init or beginning-of-conversation chrome', () => {
    renderStream({ pagination: { hasMore: false, loadingMore: false, load: () => {} } });

    expect(screen.queryByText(/Beginning of conversation/)).not.toBeInTheDocument();
  });

  test('continues with the canonical lastUserMessage effort', () => {
    const onSend = vi.fn();
    const [prompt, reply] = makeMessages('t1', 0, 2);
    renderStream({
      status: 'interrupted',
      messages: [{ ...prompt, effort: 'low' }, reply],
      lastUserMessage: { ...prompt, effort: 'medium' },
      model: 'test-model',
      permissionMode: 'autoEdit',
      onSend,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(onSend).toHaveBeenCalledWith('Continue', {
      model: 'test-model',
      mode: 'autoEdit',
      effort: 'medium',
    });
  });
});

describe('MessageStream while a reply streams', () => {
  const open = () => renderStream({ status: 'running', messages: makeMessages('t1', 0, 30) });
  const streamMore = { status: 'running', messages: makeMessages('t1', 0, 33) };

  test('a thread opens at its end and follows the new content', () => {
    const { viewport, show } = open();
    expect(atBottom(viewport)).toBe(true);
    const before = viewport.scrollTop;

    show(streamMore);

    expect(viewport.scrollTop).toBeGreaterThan(before);
    expect(atBottom(viewport)).toBe(true);
  });

  test('a small scroll up, inside the sticky threshold, releases the bottom pin', () => {
    const { viewport, show } = open();
    userScroll(viewport, viewport.scrollTop - 40);
    const before = reading(viewport);

    show(streamMore);

    expect(reading(viewport)).toEqual(before);
    expect(atBottom(viewport)).toBe(false);
  });

  test('a scroll up between the new content and its layout wins over the pin', () => {
    const { viewport, rerender } = open();
    const top = viewport.scrollTop - 200;
    rerender(streamMore);
    userScroll(viewport, top);
    const before = reading(viewport);
    settle();

    expect(reading(viewport)).toEqual(before);
  });
});

describe('MessageStream loading older messages', () => {
  const paged = (from: number): Partial<MessageStreamProps> => ({
    messages: makeMessages('t1', from, 60),
    pagination: { hasMore: from > 0, loadingMore: false, load: () => {} },
  });

  // The offset of the reader, and a row they see there. At the very top the
  // browser's scroll anchoring does nothing at all.
  test.each([
    ['at the very top', 0, 't1-30'],
    ['further down', 350, 't1-34'],
  ])('keeps the view where it was, %s', (_where, top, visibleRow) => {
    const { viewport, rerender } = renderStream(paged(30));
    userScroll(viewport, top);
    settle();
    const before = offsetOf(viewport, visibleRow);
    const element = row(viewport, visibleRow);

    rerender(paged(10));

    expect(offsetOf(viewport, visibleRow)).toBeCloseTo(before, 5);
    // The row on screen is the same element, not a new one in its place.
    if (top > 0) expect(row(viewport, visibleRow)).toBe(element);
    expect(viewport.scrollTop).toBeGreaterThan(top);
  });
});

describe('MessageStream scroll position of each thread', () => {
  const long = { threadId: 'long', messages: makeMessages('long', 0, 60) };
  const other = { threadId: 'other', messages: makeMessages('other', 0, 40) };
  const short = { threadId: 'short', messages: makeMessages('short', 0, 6) };

  test('each thread comes back to its own position', () => {
    const { viewport, show } = renderStream(long);
    userScroll(viewport, 2000);
    settle();
    const inLong = reading(viewport);

    show(other);
    userScroll(viewport, 700);
    settle();
    const inOther = reading(viewport);

    show(long);
    expect(reading(viewport)).toEqual(inLong);
    show(other);
    expect(reading(viewport)).toEqual(inOther);
  });

  test('a thread left at its bottom comes back to it after a shorter one', () => {
    const { viewport, show } = renderStream(long);
    show(short);
    userScroll(viewport, 0);
    settle();

    show(long);

    expect(atBottom(viewport)).toBe(true);
    expect(row(viewport, 'long-59')).not.toBeNull();
  });

  test('the rows of the other thread are not reused', () => {
    const { viewport, show } = renderStream(short);
    const list = screen.getByTestId('frozen-message-list');

    show(other);

    expect(screen.getByTestId('frozen-message-list')).not.toBe(list);
    expect(row(viewport, 'short-1')).toBeNull();
  });

  test('the same row is in view when the rows are higher than before', () => {
    const { viewport, show } = renderStream(long);
    userScroll(viewport, 2000);
    settle();
    const before = reading(viewport);

    show(short);
    rowHeight = 140;
    show(long);

    expect(reading(viewport)).toEqual(before);
  });

  test('the clamp of the offset by a shorter thread does not change the position left behind', () => {
    const { viewport, show, rerender } = renderStream(long);
    userScroll(viewport, 2000);
    settle();
    const saved = loadThreadScrollPosition('long');

    rerender(short);
    // The browser moved the offset to the new end and reports it.
    act(() => {
      viewport.dispatchEvent(new Event('scroll'));
    });
    settle();

    expect(loadThreadScrollPosition('long')).toEqual(saved);
    show(long);
    expect(reading(viewport).key).toBe(saved!.anchor!.key);
  });

  test('a scroll right after a thread opens is kept', () => {
    const { viewport, show } = renderStream(short);
    show(long);
    userScroll(viewport, 1500);
    settle();
    const before = reading(viewport);

    show(short);
    show(long);

    expect(reading(viewport)).toEqual(before);
  });

  test('a position saved in an earlier session is restored to a row far from the end', () => {
    saveThreadScrollPosition('long', {
      progress: 0.2,
      anchor: { key: 'long-12', offsetFromViewportTop: 32 },
    });

    const { viewport } = renderStream(long);

    expect(offsetOf(viewport, 'long-12')).toBeCloseTo(32, 5);
  });

  test('without its row, a position is restored by how far the thread was scrolled', () => {
    saveThreadScrollPosition('long', {
      progress: 0.5,
      anchor: { key: 'gone', offsetFromViewportTop: 0 },
    });

    const { viewport } = renderStream(long);

    const progress = viewport.scrollTop / (viewport.scrollHeight - viewport.clientHeight);
    expect(progress).toBeCloseTo(0.5, 1);
  });

  test('the bottom is saved without a row', () => {
    const { viewport } = renderStream(long);
    userScroll(viewport, viewport.scrollHeight);
    settle();

    expect(loadThreadScrollFetchOptions('long')).toEqual({ messageProgress: 1 });
  });
});
