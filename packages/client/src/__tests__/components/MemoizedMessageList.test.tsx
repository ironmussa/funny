import { beforeEach, describe, test, expect, vi, mock, setDefaultTimeout } from 'bun:test';

import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { createRef, useMemo, useRef, type RefObject } from 'react';

import type { MemoizedMessageListHandle } from '@/components/thread/MemoizedMessageList';
import { useTurnEndHover } from '@/components/thread/use-turn-end-hover';
import { TooltipProvider } from '@/components/ui/tooltip';

import { buildRect, expectInstance } from '../helpers/builders-components';
import { mockT } from '../helpers/mock-i18n';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

mock.module('react-i18next', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => mockT(i18nKey),
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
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

const actualStoresSettingsStore = { ...(await import('@/stores/settings-store')) };
mock.module('@/stores/settings-store', () => {
  const actual = actualStoresSettingsStore;
  return {
    ...actual,
    useSettingsStore: Object.assign(
      (selector?: (s: { fontSize: string }) => unknown) =>
        selector ? selector({ fontSize: 'default' }) : { fontSize: 'default' },
      { getState: () => ({ fontSize: 'default', toolPermissions: {} }) },
    ),
  };
});

mock.module('@/components/ToolCallCard', () => ({
  ToolCallCard: ({ name }: any) => <div data-testid="tool-call-card">{name}</div>,
}));

mock.module('@/components/ToolCallGroup', () => ({
  ToolCallGroup: ({ name }: any) => <div data-testid="tool-call-group">{name}</div>,
}));

mock.module('@/components/thread/MessageContent', () => ({
  MessageContent: ({ content }: any) => <div>{content}</div>,
  CopyButton: () => null,
}));

// Only DOM attributes and handlers reach the div: component props (`forkDisabled`, …) would warn.
function domAttributes(props: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(props).filter(([key]) =>
      /^(data-|aria-|on[A-Z])|^(id|className|role)$/.test(key),
    ),
  );
}

mock.module('@/components/thread/UserMessageCard', () => ({
  UserMessageCard: ({ content, ...props }: any) => <div {...domAttributes(props)}>{content}</div>,
}));

mock.module('@/components/thread/GitEventCard', () => ({
  GitEventCard: () => null,
}));

mock.module('@/components/thread/CompactionEventCard', () => ({
  CompactionEventCard: () => null,
}));

mock.module('@/components/thread/WorkflowEventGroup', () => ({
  WorkflowEventGroup: () => null,
}));

interface VirtualizerMockState {
  start: number | undefined;
  visibleCount: number;
  scrollOffset: number;
  instance: any;
  lastOptions: any;
  measureCalls: number;
  resizeItemCalls: { index: number; size: number }[];
  scrollToIndexCalls: { index: number; opts?: { align?: string } }[];
  scrollToOffsetCalls: { offset: number; opts?: { align?: string } }[];
}

const virtualizerMockState = ((): VirtualizerMockState => ({
  start: undefined,
  visibleCount: 12,
  scrollOffset: 0,
  instance: null,
  lastOptions: undefined,
  measureCalls: 0,
  resizeItemCalls: [],
  scrollToIndexCalls: [],
  scrollToOffsetCalls: [],
}))();

mock.module('@tanstack/react-virtual', () => ({
  // Mirrors the real adapter: ONE stable instance per component whose
  // scrollOffset reflects the live scroll position (getter into mock state)
  // even between React renders.
  useVirtualizer: (opts: any) => {
    virtualizerMockState.lastOptions = opts;
    const count = opts.count ?? 0;
    const visibleCount = Math.min(count, virtualizerMockState.visibleCount);
    const start = virtualizerMockState.start ?? Math.max(0, count - visibleCount);
    const virtualItems = Array.from({ length: visibleCount }, (_, i) => {
      const index = start + i;
      const itemStart = index * 120;
      return {
        index,
        key: opts.getItemKey?.(index) ?? index,
        start: itemStart,
        end: itemStart + 120,
        size: 120,
        lane: 0,
      };
    });

    const instance = (virtualizerMockState.instance ??= {
      measureElement: () => {},
      scrollToIndex: (index: number, opts?: { align?: string }) => {
        virtualizerMockState.scrollToIndexCalls.push({ index, opts });
      },
      getOffsetForIndex: (index: number) => [index * 120, 'start'] as const,
      scrollToOffset: (offset: number, opts?: { align?: string }) => {
        virtualizerMockState.scrollToOffsetCalls.push({ offset, opts });
      },
      measure: () => {
        virtualizerMockState.measureCalls += 1;
      },
      resizeItem: (index: number, size: number) => {
        virtualizerMockState.resizeItemCalls.push({ index, size });
      },
      get scrollOffset() {
        return virtualizerMockState.scrollOffset;
      },
      set scrollOffset(offset: number) {
        virtualizerMockState.scrollOffset = offset;
      },
      isScrolling: false,
      itemSizeCache: new Map(),
      scrollState: null,
    });
    instance.getVirtualItems = () => virtualItems;
    instance.getTotalSize = () => count * 120;
    return instance;
  },
}));

// Imported after the mocks, which bun does not hoist.
const { MemoizedMessageList } = await import('@/components/thread/MemoizedMessageList');

function makeMessages(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `message ${i}`,
    timestamp: new Date(1700000000000 + i * 1000).toISOString(),
  }));
}

function makeMessagesWithToolCalls(toolCalls: any[]) {
  return [
    {
      id: 'u1',
      role: 'user',
      content: 'start',
      timestamp: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: '2026-01-01T00:00:01.000Z',
      toolCalls,
    },
  ];
}

function Harness({
  messages,
  leadingUserMessage,
  threadEvents,
  compactionEvents,
  viewportHeight,
  listRef,
}: {
  messages: any[];
  leadingUserMessage?: any;
  threadEvents?: any[];
  compactionEvents?: any[];
  viewportHeight?: number;
  listRef?: RefObject<MemoizedMessageListHandle | null>;
}) {
  const hoverRef = useRef<HTMLDivElement>(null);
  useTurnEndHover(hoverRef);
  const initialScrollElement = useMemo(() => {
    const initialScrollElement = document.createElement('div');
    if (viewportHeight !== undefined) {
      Object.defineProperty(initialScrollElement, 'clientHeight', {
        value: viewportHeight,
        configurable: true,
      });
    }
    return initialScrollElement;
  }, [viewportHeight]);
  const scrollRef = useRef<HTMLDivElement>(initialScrollElement);
  return (
    <TooltipProvider>
      <div
        ref={(node) => {
          if (!node) return;
          if (viewportHeight !== undefined) {
            Object.defineProperty(node, 'clientHeight', {
              value: viewportHeight,
              configurable: true,
            });
          }
          scrollRef.current = node;
          hoverRef.current = node;
        }}
        data-testid="viewport"
      >
        <MemoizedMessageList
          ref={listRef}
          messages={messages}
          leadingUserMessage={leadingUserMessage}
          threadEvents={threadEvents}
          compactionEvents={compactionEvents}
          threadId="t1"
          knownIds={new Set()}
          snapshotMap={new Map()}
          onSend={() => {}}
          onOpenLightbox={() => {}}
          scrollRef={scrollRef}
        />
      </div>
    </TooltipProvider>
  );
}

describe('MemoizedMessageList virtualization', () => {
  beforeEach(() => {
    virtualizerMockState.start = undefined;
    virtualizerMockState.visibleCount = 12;
    virtualizerMockState.scrollOffset = 0;
    virtualizerMockState.instance = null;
    virtualizerMockState.lastOptions = undefined;
    virtualizerMockState.measureCalls = 0;
    virtualizerMockState.resizeItemCalls = [];
    virtualizerMockState.scrollToIndexCalls = [];
    virtualizerMockState.scrollToOffsetCalls = [];
  });

  test('keeps completion visible over row gaps without extending into the next turn', () => {
    const { container } = render(<Harness messages={makeMessages(4)} />);
    const gap = container.querySelector('[data-turn-section="m0"] [data-turn-hover-gap]')!;
    const bar = container.querySelector('[data-turn-end-for="m0"]')!;
    expect(gap).toBeTruthy();
    expect(bar).toBeTruthy();
    fireEvent.mouseOver(gap);
    expect(bar).toHaveAttribute('data-hovered');
    const endRow = bar.closest('[data-virtual-row-key]')!;
    expect(endRow.querySelector('[data-turn-hover-gap]')).toBeNull();
    fireEvent.mouseOver(container.querySelector('[data-turn-section="m2"]')!);
    expect(bar).not.toHaveAttribute('data-hovered');
  });

  test('keeps mounted item rows bounded for a long loaded thread', async () => {
    const { getByTestId } = render(<Harness messages={makeMessages(120)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() =>
      expect(viewport.querySelectorAll('[data-item-key]').length).toBeGreaterThan(0),
    );
    expect(viewport.querySelectorAll('[data-item-key]').length).toBeLessThan(120);
  });

  test('renders assistant text without a card surface', async () => {
    const { getByTestId } = render(<Harness messages={makeMessages(2)} />);

    const assistantMessage = await waitFor(() => getByTestId('assistant-message-m1'));

    expect(assistantMessage.textContent).toContain('message 1');
    expect(assistantMessage).not.toHaveClass('rounded-lg', 'border', 'bg-card', 'shadow-sm');
  });

  test('does not render an assistant message timestamp', async () => {
    const { getByTestId } = render(<Harness messages={makeMessages(2)} />);

    const assistantMessage = await waitFor(() => getByTestId('assistant-message-m1'));

    expect(assistantMessage.querySelector('.thread-timestamp')).toBeNull();
  });

  test('does not count the sticky section context as a measured item row', async () => {
    const { getByTestId } = render(<Harness messages={makeMessages(121)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() =>
      expect(viewport.querySelectorAll('[data-item-key]').length).toBeGreaterThan(0),
    );
    // The 12 measured rows include four end-of-turn bars, not sticky copies.
    expect(viewport.querySelectorAll('[data-virtual-row-key]')).toHaveLength(12);
    expect(viewport.querySelectorAll('[data-item-key]')).toHaveLength(8);
    expect(getByTestId('sticky-section-context').querySelector('[data-item-key]')).toBeNull();
  });

  test('shows sticky section context when the owner row remains mounted only by overscan', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 12;
    virtualizerMockState.scrollOffset = 180;

    const { getByTestId } = render(<Harness messages={makeMessages(20)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="m0"]')).toBeTruthy());

    expect(viewport.querySelectorAll('[data-testid="user-message-m0"]')).toHaveLength(2);
    expect(getByTestId('sticky-section-context').className).toContain('z-50');
    expect(viewport.querySelector('[data-virtual-row-key="m1"]')?.className).toContain('z-0');
  });

  test('shows sticky section context when a long response outgrows its virtual estimate', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 2;
    // The two mocked rows end at 240px, but a response can grow after its
    // initial estimate while the measured container already allows scrolling.
    virtualizerMockState.scrollOffset = 1_000;

    const { getByTestId } = render(<Harness messages={makeMessages(2)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(getByTestId('sticky-section-context')).toBeTruthy());
    expect(viewport.querySelectorAll('[data-testid="user-message-m0"]')).toHaveLength(2);
  });

  test('does not show sticky section context while the user row is already visible at the top', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 1;
    virtualizerMockState.scrollOffset = 0;

    const { getByTestId, queryByTestId } = render(<Harness messages={makeMessages(4)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="m0"]')).toBeTruthy());

    expect(queryByTestId('sticky-section-context')).toBeNull();
  });

  test('does not show sticky section context while the user row is partially visible', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 1;
    virtualizerMockState.scrollOffset = 4;

    const { getByTestId, queryByTestId } = render(<Harness messages={makeMessages(4)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="m0"]')).toBeTruthy());

    expect(queryByTestId('sticky-section-context')).toBeNull();
  });

  test('does not show sticky section context when a stale virtual estimate says the visible user row has passed', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 2;
    virtualizerMockState.scrollOffset = 130;

    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    rectSpy.mockImplementation(function (this: Element) {
      if (this.getAttribute('data-testid') === 'viewport') {
        return buildRect({ top: 0, bottom: 300, height: 300 });
      }
      if (this instanceof HTMLElement && this.clientHeight === 300) {
        return buildRect({ top: 0, bottom: 300, height: 300 });
      }
      if (this.getAttribute('data-section-msg-id') === 'm0') {
        return buildRect({ top: -80, bottom: 40, height: 120 });
      }
      return buildRect({ top: 0, bottom: 0, height: 0 });
    });

    try {
      const { getByTestId } = render(<Harness messages={makeMessages(4)} viewportHeight={300} />);
      const viewport = getByTestId('viewport');

      await waitFor(() => expect(viewport.querySelector('[data-item-key="m0"]')).toBeTruthy());
      await act(async () => {});

      // The copy stays mounted (so dock/undock can animate) but must not be
      // docked while the real card is visible in the viewport.
      await waitFor(() => expect(getByTestId('sticky-section-card').dataset.docked).toBe('false'));
      expect(getByTestId('sticky-section-card').className).toContain('opacity-0');
    } finally {
      rectSpy.mockRestore();
    }
  });

  test('docks the sticky copy through an animated transition instead of popping in', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 12;
    virtualizerMockState.scrollOffset = 180;

    const { getByTestId } = render(<Harness messages={makeMessages(20)} />);

    await waitFor(() => expect(getByTestId('sticky-section-card')).toBeTruthy());
    const card = getByTestId('sticky-section-card');
    // The dock state is class-driven with a CSS transition so both docking
    // and undocking animate; a keyed remount would pop in fully formed.
    expect(card.className).toContain('transition-[opacity,transform]');
    await waitFor(() => expect(getByTestId('sticky-section-card').dataset.docked).toBe('true'));
    expect(getByTestId('sticky-section-card').className).toContain('opacity-100');
    // Rows scroll under the docked copy, so it masks them above the card. Below
    // the card there is no fixed band: it and the footer open only on hover.
    const docked = getByTestId('sticky-section-card');
    expect(docked).toHaveClass('bg-background', 'hover:pb-3');
    expect(docked).not.toHaveClass('pb-3');
  });

  test('shows sticky context for the first visible section when a later user row is visible', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 4;
    virtualizerMockState.scrollOffset = 130;

    const { getByTestId } = render(<Harness messages={makeMessages(6)} viewportHeight={240} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="m2"]')).toBeTruthy());

    expect(getByTestId('sticky-section-context')).toBeTruthy();
    expect(viewport.querySelectorAll('[data-testid="user-message-m0"]')).toHaveLength(2);
    expect(viewport.querySelector('[data-item-key="m2"]')).toBeTruthy();
  });

  test('pushes the sticky section context up as the next user row reaches it', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 4;
    // Rows are 120px in the mock: next user row m2 starts at 360. With the
    // sticky content measuring 100px, offset 300 leaves 60px of headroom, so
    // the sticky copy must be pushed up by 40px.
    virtualizerMockState.scrollOffset = 300;

    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    rectSpy.mockImplementation(function (this: Element) {
      const height = this.closest('[data-testid="sticky-section-context"]') ? 100 : 0;
      return {
        top: 0,
        left: 0,
        right: 0,
        bottom: height,
        width: 0,
        height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });

    try {
      const { getByTestId } = render(<Harness messages={makeMessages(6)} />);

      await waitFor(() =>
        expect(getByTestId('sticky-section-content').style.transform).toBe('translateY(-40px)'),
      );
    } finally {
      rectSpy.mockRestore();
    }
  });

  test('updates the sticky push per scroll event without waiting for a virtualizer re-render', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 4;
    virtualizerMockState.scrollOffset = 300;

    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    rectSpy.mockImplementation(function (this: Element) {
      const height = this.closest('[data-testid="sticky-section-context"]') ? 100 : 0;
      return {
        top: 0,
        left: 0,
        right: 0,
        bottom: height,
        width: 0,
        height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });

    try {
      const { getByTestId } = render(<Harness messages={makeMessages(6)} />);

      await waitFor(() =>
        expect(getByTestId('sticky-section-content').style.transform).toBe('translateY(-40px)'),
      );

      // Simulate scroll frames between virtualizer notifications: the
      // instance's scrollOffset advances but the virtualizer does not notify
      // React (its range has not changed), so no new offset reaches a render.
      virtualizerMockState.scrollOffset = 320;
      fireEvent.scroll(getByTestId('viewport'));

      expect(getByTestId('sticky-section-content').style.transform).toBe('translateY(-60px)');
    } finally {
      rectSpy.mockRestore();
    }
  });

  test('does not push the sticky section context while the next user row is far below', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 4;
    // Next user row m2 (start 360) is 110px below the offset, beyond the
    // 100px sticky content height, so no push applies.
    virtualizerMockState.scrollOffset = 250;

    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    rectSpy.mockImplementation(function (this: Element) {
      const height = this.closest('[data-testid="sticky-section-context"]') ? 100 : 0;
      return {
        top: 0,
        left: 0,
        right: 0,
        bottom: height,
        width: 0,
        height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });

    try {
      const { getByTestId } = render(<Harness messages={makeMessages(6)} />);

      await waitFor(() => expect(getByTestId('sticky-section-content')).toBeTruthy());
      await act(async () => {});
      expect(getByTestId('sticky-section-content').style.transform).toBe('');
    } finally {
      rectSpy.mockRestore();
    }
  });

  test('uses leading user context when the owner row is outside the loaded window', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 2;

    const messages = [
      {
        id: 'a1',
        role: 'assistant',
        content: 'first response chunk',
        timestamp: '2026-01-01T00:00:01.000Z',
      },
      {
        id: 'a2',
        role: 'assistant',
        content: 'second response chunk',
        timestamp: '2026-01-01T00:00:02.000Z',
      },
    ];
    const leadingUserMessage = {
      id: 'u0',
      role: 'user',
      content: 'prompt outside the loaded window',
      timestamp: '2026-01-01T00:00:00.000Z',
    };

    const { getByTestId } = render(
      <Harness messages={messages} leadingUserMessage={leadingUserMessage} />,
    );
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(getByTestId('sticky-section-context')).toBeTruthy());

    expect(viewport.querySelectorAll('[data-testid="user-message-u0"]')).toHaveLength(1);
    expect(viewport.querySelector('[data-item-key="u0"]')).toBeNull();
    expect(
      viewport
        .querySelector<HTMLElement>('[data-virtual-row-key="a1"]')
        ?.style.getPropertyValue('--message-row-offset'),
    ).not.toBe('0px');
  });

  test.each([1, 2])(
    'reserves prompt space when a short loaded window starts with %i tool calls',
    async (count) => {
      virtualizerMockState.start = 0;
      const messages = makeMessagesWithToolCalls(
        Array.from({ length: count }, (_, i) => ({
          id: `tool-${i}`,
          name: 'Bash',
          input: '{"command":"pwd"}',
          output: '/project',
        })),
      );
      const { getByTestId } = render(
        <Harness
          messages={messages.slice(1)}
          leadingUserMessage={messages[0]}
          viewportHeight={900}
        />,
      );

      await waitFor(() => expect(getByTestId('sticky-section-card').dataset.docked).toBe('true'));
      const firstRow = getByTestId('viewport').querySelector<HTMLElement>('[data-virtual-row-key]');
      expect(firstRow).toBeTruthy();
      expect(firstRow).toHaveClass('[transform:translateY(var(--message-row-offset))]');
      const offset = Number(
        firstRow!.style.getPropertyValue('--message-row-offset').match(/^([-\d.]+)px$/)?.[1],
      );
      expect(offset).toBeGreaterThan(0);
    },
  );

  test('captures and restores a visible virtual row anchor', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 3;
    const listRef = createRef<MemoizedMessageListHandle>();
    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    rectSpy.mockImplementation(function (this: Element) {
      if (this.getAttribute('data-testid') === 'viewport') {
        return buildRect({ top: 0, bottom: 300, height: 300 });
      }
      const rowKey = this.getAttribute('data-virtual-row-key');
      if (rowKey === 'm0') return buildRect({ top: -120, bottom: -20, height: 100 });
      if (rowKey === 'm1') return buildRect({ top: 40, bottom: 160, height: 120 });
      if (rowKey === 'm2') return buildRect({ top: 170, bottom: 290, height: 120 });
      return buildRect({ top: 0, bottom: 0, height: 0 });
    });

    try {
      const { getByTestId } = render(
        <Harness messages={makeMessages(6)} viewportHeight={300} listRef={listRef} />,
      );
      const viewport = getByTestId('viewport');

      await waitFor(() =>
        expect(viewport.querySelector('[data-virtual-row-key="m1"]')).toBeTruthy(),
      );

      const anchor = listRef.current?.captureVisibleAnchor();
      expect(anchor).toEqual({ key: 'm1', offsetFromViewportTop: 40 });
      if (!anchor) throw new Error('Expected a visible anchor');

      viewport.scrollTop = 100;
      rectSpy.mockImplementation(function (this: Element) {
        if (this.getAttribute('data-testid') === 'viewport') {
          return buildRect({ top: 0, bottom: 300, height: 300 });
        }
        if (this.getAttribute('data-virtual-row-key') === 'm1') {
          return buildRect({ top: 75, bottom: 195, height: 120 });
        }
        return buildRect({ top: 0, bottom: 0, height: 0 });
      });

      expect(listRef.current?.restoreScrollAnchor(anchor)).toBe(true);
      expect(viewport.scrollTop).toBe(135);
    } finally {
      rectSpy.mockRestore();
    }
  });

  test('restores an unmounted virtual row anchor by estimated offset before drift correction', async () => {
    virtualizerMockState.start = 3;
    virtualizerMockState.visibleCount = 2;
    const listRef = createRef<MemoizedMessageListHandle>();
    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    rectSpy.mockImplementation(function (this: Element) {
      if (this.getAttribute('data-testid') === 'viewport') {
        return buildRect({ top: 0, bottom: 300, height: 300 });
      }
      return buildRect({ top: 0, bottom: 0, height: 0 });
    });

    try {
      const { getByTestId } = render(
        <Harness messages={makeMessages(6)} viewportHeight={300} listRef={listRef} />,
      );
      await waitFor(() =>
        expect(getByTestId('viewport').querySelector('[data-virtual-row-key="m3"]')).toBeTruthy(),
      );

      expect(listRef.current?.restoreScrollAnchor({ key: 'm1', offsetFromViewportTop: 40 })).toBe(
        true,
      );

      expect(virtualizerMockState.scrollToOffsetCalls).toEqual([
        { offset: 80, opts: { align: 'start' } },
      ]);
      expect(virtualizerMockState.scrollToIndexCalls).toEqual([]);
    } finally {
      rectSpy.mockRestore();
    }
  });

  test('clicking a sticky user card scrolls to the original virtual row when it is not mounted', async () => {
    virtualizerMockState.start = 1;
    virtualizerMockState.visibleCount = 1;
    virtualizerMockState.scrollOffset = 130;

    const { getByTestId } = render(<Harness messages={makeMessages(4)} />);

    await waitFor(() => expect(getByTestId('sticky-section-context')).toBeTruthy());

    fireEvent.click(getByTestId('user-message-m0'));

    expect(virtualizerMockState.scrollToIndexCalls).toEqual([
      { index: 0, opts: { align: 'start' } },
    ]);
  });

  test('does not use content-visibility placeholders for variable-height tool rows', async () => {
    const messages = makeMessagesWithToolCalls([
      {
        id: 'think-1',
        name: 'Think',
        input: { content: 'long reasoning content' },
        timestamp: '2026-01-01T00:00:01.000Z',
      },
    ]);
    const { getByTestId } = render(<Harness messages={messages} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="think-1"]')).toBeTruthy());

    const row = viewport.querySelector<HTMLElement>('[data-item-key="think-1"]')!;
    expect(row.style.contentVisibility).toBe('');
    expect(row.style.containIntrinsicSize).toBe('');
  });

  test('does not use content-visibility placeholders for event rows', async () => {
    const threadEvents = [
      {
        id: 'workflow-started',
        type: 'workflow:started',
        data: { workflowId: 'wf1', action: 'commit' },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'workflow-commit',
        type: 'git:commit',
        data: { workflowId: 'wf1', message: 'commit changes' },
        createdAt: '2026-01-01T00:00:01.000Z',
      },
      {
        id: 'git-push',
        type: 'git:push',
        data: { message: 'pushed branch' },
        createdAt: '2026-01-01T00:00:02.000Z',
      },
    ];
    const compactionEvents = [
      {
        timestamp: '2026-01-01T00:00:03.000Z',
        preTokens: 12000,
        trigger: 'manual',
      },
    ];

    const { getByTestId } = render(
      <Harness messages={[]} threadEvents={threadEvents} compactionEvents={compactionEvents} />,
    );
    const viewport = getByTestId('viewport');

    await waitFor(() =>
      expect(viewport.querySelector('[data-item-key="workflow-workflow-started"]')).toBeTruthy(),
    );

    for (const key of [
      'workflow-workflow-started',
      'git-push',
      'compact-2026-01-01T00:00:03.000Z',
    ]) {
      const row = viewport.querySelector<HTMLElement>(`[data-item-key="${key}"]`)!;
      expect(row.style.contentVisibility).toBe('');
      expect(row.style.containIntrinsicSize).toBe('');
    }
  });

  test('keeps TanStack scroll compensation for rows measured above the viewport', async () => {
    const { getByTestId } = render(<Harness messages={makeMessages(4)} />);

    await waitFor(() =>
      expect(getByTestId('viewport').querySelector('[data-item-key="m0"]')).toBeTruthy(),
    );

    // TanStack's default compensates a row's first measurement above the
    // viewport, also during a manual scroll. Overriding it to skip that case
    // made the view jump to older messages when scrolling up past a tall row.
    expect(virtualizerMockState.instance?.shouldAdjustScrollPositionOnItemSizeChange).toBe(
      undefined,
    );
  });

  describe('a scroll position the virtualizer moved', () => {
    // The virtualizer corrects the scroll position at once and notifies with
    // `sync = false`; the rows only move on the next commit. A commit left to
    // React's scheduler lands after the paint, so the content was shown
    // displaced for a frame.
    const mountAtFirstRows = async () => {
      virtualizerMockState.start = 0;
      virtualizerMockState.visibleCount = 2;
      const messages = makeMessages(40);
      const view = render(<Harness messages={messages} />);
      const viewport = view.getByTestId('viewport');
      await waitFor(() => expect(viewport.querySelector('[data-index="0"]')).toBeTruthy());
      // A second commit subscribes the list to the viewport the parent set.
      view.rerender(<Harness messages={messages} />);
      return viewport;
    };
    const runMicrotasks = () => Promise.resolve().then(() => Promise.resolve());
    // These tests are about WHEN React commits a notification that arrives outside any
    // event handler. act() would flush it itself and hide the answer, so the check runs
    // with React's act environment off for just that window.
    const notifyOutsideAct = async (notify: () => void) => {
      const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
      const previous = env.IS_REACT_ACT_ENVIRONMENT;
      env.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        notify();
        await runMicrotasks();
      } finally {
        env.IS_REACT_ACT_ENVIRONMENT = previous;
      }
    };

    test('commits the moved rows before the next task', async () => {
      const viewport = await mountAtFirstRows();

      virtualizerMockState.start = 10;
      viewport.scrollTop = 500;
      await notifyOutsideAct(() =>
        virtualizerMockState.lastOptions.onChange(virtualizerMockState.instance, false),
      );

      expect(viewport.querySelector('[data-index="10"]')).toBeTruthy();
      expect(viewport.querySelector('[data-index="0"]')).toBeNull();
    });

    test('leaves a scroll notification to the scheduler', async () => {
      const viewport = await mountAtFirstRows();

      virtualizerMockState.start = 10;
      viewport.scrollTop = 500;
      await notifyOutsideAct(() =>
        virtualizerMockState.lastOptions.onChange(virtualizerMockState.instance, true),
      );

      expect(viewport.querySelector('[data-index="10"]')).toBeNull();
    });

    test('leaves a resize that did not move the scroll position to the scheduler', async () => {
      const viewport = await mountAtFirstRows();
      viewport.scrollTop = 500;
      fireEvent.scroll(viewport);

      virtualizerMockState.start = 10;
      await notifyOutsideAct(() =>
        virtualizerMockState.lastOptions.onChange(virtualizerMockState.instance, false),
      );

      expect(viewport.querySelector('[data-index="10"]')).toBeNull();
    });
  });

  test('uses resize observer border-box height for virtual row measurements', async () => {
    const { getByTestId } = render(<Harness messages={makeMessages(2)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="m0"]')).toBeTruthy());

    const row = document.createElement('div');
    row.dataset.virtualRowKey = 'm0';
    row.getBoundingClientRect = vi.fn(() => buildRect({ height: 10 }));

    const height = virtualizerMockState.lastOptions.measureElement(row, {
      borderBoxSize: [{ blockSize: 88 }],
    });

    expect(height).toBe(88);
    expect(row.getBoundingClientRect).not.toHaveBeenCalled();
    expect(virtualizerMockState.lastOptions.estimateSize(0)).toBe(88);
  });

  test('reapplies mounted row heights after resetting virtual measurements', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 2;
    const listRef = createRef<MemoizedMessageListHandle>();
    const { getByTestId } = render(<Harness messages={makeMessages(2)} listRef={listRef} />);
    const viewport = getByTestId('viewport');

    await waitFor(() =>
      expect(viewport.querySelectorAll('[data-virtual-row-key]')).toHaveLength(2),
    );

    const rows = Array.from(viewport.querySelectorAll<HTMLElement>('[data-virtual-row-key]'));
    rows[0]!.getBoundingClientRect = vi.fn(() => buildRect({ height: 480 }));
    rows[1]!.getBoundingClientRect = vi.fn(() => buildRect({ height: 96 }));
    virtualizerMockState.measureCalls = 0;
    virtualizerMockState.resizeItemCalls = [];

    act(() => listRef.current?.remeasure?.());

    expect(virtualizerMockState.measureCalls).toBe(1);
    expect(virtualizerMockState.resizeItemCalls).toEqual([
      { index: 0, size: 480 },
      { index: 1, size: 96 },
    ]);
    expect(virtualizerMockState.lastOptions.estimateSize(0)).toBe(480);
  });

  test('appending rows while a reply streams does not reset every measured row', async () => {
    const flushFrames = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const { rerender } = render(<Harness messages={makeMessages(4)} />);
    await flushFrames();
    virtualizerMockState.measureCalls = 0;

    rerender(<Harness messages={makeMessages(6)} />);
    await flushFrames();

    expect(virtualizerMockState.measureCalls).toBe(0);
  });

  test('a row inserted before existing rows still resets the measurements', async () => {
    const flushFrames = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const messages = makeMessages(4);
    const { rerender } = render(<Harness messages={messages} />);
    await flushFrames();
    virtualizerMockState.measureCalls = 0;

    const inserted = {
      id: 'm-earlier',
      role: 'assistant',
      content: 'an earlier message',
      timestamp: new Date(1700000000500).toISOString(),
    };
    rerender(<Harness messages={[messages[0], inserted, ...messages.slice(1)]} />);
    await flushFrames();

    expect(virtualizerMockState.measureCalls).toBeGreaterThan(0);
  });

  test('reserves observed row overflow beyond the virtualizer total estimate', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 2;

    const { getByTestId } = render(<Harness messages={makeMessages(2)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-virtual-row-key="m0"]')).toBeTruthy());

    const row = viewport.querySelector<HTMLElement>('[data-virtual-row-key="m0"]')!;
    const virtualContainer = expectInstance(row.parentElement, HTMLElement);
    virtualContainer.getBoundingClientRect = vi.fn(() =>
      buildRect({
        top: 0,
      }),
    );
    row.getBoundingClientRect = vi.fn(() =>
      buildRect({
        bottom: 300,
        height: 300,
      }),
    );

    act(() => {
      virtualizerMockState.lastOptions.measureElement(row, {
        borderBoxSize: [{ blockSize: 300 }],
      });
    });

    await waitFor(() =>
      expect(virtualContainer.style.getPropertyValue('--message-list-height')).toBe('300px'),
    );
  });

  test('caps list height at the measured bottom of the final row', async () => {
    virtualizerMockState.start = 0;
    virtualizerMockState.visibleCount = 2;

    const { getByTestId } = render(<Harness messages={makeMessages(2)} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-virtual-row-key="m1"]')).toBeTruthy());

    const row = viewport.querySelector<HTMLElement>('[data-virtual-row-key="m1"]')!;
    const virtualContainer = expectInstance(row.parentElement, HTMLElement);
    virtualContainer.getBoundingClientRect = vi.fn(() =>
      buildRect({
        top: 0,
      }),
    );
    row.getBoundingClientRect = vi.fn(() =>
      buildRect({
        bottom: 160,
        height: 40,
      }),
    );

    act(() => {
      virtualizerMockState.lastOptions.measureElement(row, {
        borderBoxSize: [{ blockSize: 40 }],
      });
    });

    await waitFor(() =>
      expect(virtualContainer.style.getPropertyValue('--message-list-height')).toBe('160px'),
    );
  });

  test('uses a conservative initial estimate for collapsed user message cards', async () => {
    const messages = [
      {
        id: 'u1',
        role: 'user',
        content: Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n'),
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'a1',
        role: 'assistant',
        content: 'response',
        timestamp: '2026-01-01T00:00:01.000Z',
      },
    ];

    const { getByTestId } = render(<Harness messages={messages} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="u1"]')).toBeTruthy());

    // Includes bottom row padding and the hover footer; the list gap separates turns above.
    expect(virtualizerMockState.lastOptions.estimateSize(0)).toBe(146);
    expect(viewport.querySelector('[data-user-msg="u1"]')).not.toHaveClass('pt-3');
  });

  test('does not use content-visibility placeholders for variable-height tool runs', async () => {
    const messages = makeMessagesWithToolCalls([
      {
        id: 'think-1',
        name: 'Think',
        input: { content: 'first tool' },
        timestamp: '2026-01-01T00:00:01.000Z',
      },
      {
        id: 'bash-1',
        name: 'Bash',
        input: { command: 'bun test' },
        output: 'a\nb\nc',
        timestamp: '2026-01-01T00:00:02.000Z',
      },
    ]);
    const { getByTestId } = render(<Harness messages={messages} />);
    const viewport = getByTestId('viewport');

    await waitFor(() => expect(viewport.querySelector('[data-item-key="think-1"]')).toBeTruthy());

    const row = viewport.querySelector<HTMLElement>('[data-item-key="think-1"]')!;
    expect(row.style.contentVisibility).toBe('');
    expect(row.style.containIntrinsicSize).toBe('');
  });
});
