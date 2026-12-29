import {
  afterEach,
  beforeEach,
  describe,
  test,
  expect,
  vi,
  mock,
  setDefaultTimeout,
} from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { fireEvent, render } from '@testing-library/react';
import { createRef, useCallback, useRef, type RefObject } from 'react';

import type { MessageListHandle } from '@/components/thread/message-list-types';
import { useTurnEndHover } from '@/components/thread/use-turn-end-hover';
import { ROWS_MOUNTED_WITHOUT_VIEWPORT } from '@/components/thread/use-virtual-window';
import { TooltipProvider } from '@/components/ui/tooltip';
import { makeLongThread } from '@/test-fixtures/long-thread-fixture';

import { expectInstance } from '../helpers/builders-components';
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

const userCardRenders = new Map<string, number>();
mock.module('@/components/thread/UserMessageCard', () => ({
  UserMessageCard: ({ content, ...props }: any) => {
    userCardRenders.set(content, (userCardRenders.get(content) ?? 0) + 1);
    return <div {...domAttributes(props)}>{content}</div>;
  },
}));

// Imported after the mocks, which bun does not hoist.
const { FrozenMessageList } = await import('@/components/thread/FrozenMessageList');
const { OffscreenRowSkippingContext } =
  await import('@/components/thread/offscreen-row-skipping-context');

/** A viewport tall enough for every row of the default thread. */
const SHOWS_A_SHORT_THREAD = 10_000;

function Harness({
  handleRef,
  messages,
  lastUserMessage,
  leadingUserMessage,
  viewportHeight = SHOWS_A_SHORT_THREAD,
}: {
  handleRef: RefObject<MessageListHandle | null>;
  messages?: any[];
  lastUserMessage?: any;
  leadingUserMessage?: any;
  /** 0 is a list whose viewport has no size: jsdom lays nothing out. */
  viewportHeight?: number;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useCallback(
    (element: HTMLDivElement | null) => {
      scrollRef.current = element;
      if (element) Object.defineProperty(element, 'clientHeight', { value: viewportHeight });
    },
    [viewportHeight],
  );
  useTurnEndHover(scrollRef);
  const fx = makeLongThread({ messageCount: 10, seed: 5, toolCallRatio: 1 });
  return (
    <TooltipProvider>
      <div ref={viewportRef} className="overflow-auto">
        <FrozenMessageList
          ref={handleRef}
          messages={messages ?? fx.messages}
          lastUserMessage={lastUserMessage}
          leadingUserMessage={leadingUserMessage}
          threadId={fx.threadId}
          threadStatus="idle"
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

// Stable props: a list whose parent re-renders it with the same handlers.
const stableProps = {
  knownIds: new Set<string>(),
  snapshotMap: new Map<string, number>(),
  onSend: () => {},
  onOpenLightbox: () => {},
};

function StableHarness({ messages }: { messages: any[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <TooltipProvider>
      <div ref={scrollRef} data-testid="viewport" className="overflow-auto">
        <FrozenMessageList
          messages={messages}
          threadId="thread-1"
          threadStatus="running"
          scrollRef={scrollRef}
          {...stableProps}
        />
      </div>
    </TooltipProvider>
  );
}

/** Gives an element a fixed box, as jsdom lays nothing out. */
function placeAt(el: Element, top: number, bottom: number) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    top,
    bottom,
    height: bottom - top,
    left: 0,
    right: 800,
    width: 800,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
}

class NoopIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe('FrozenMessageList', () => {
  beforeEach(() => {
    // jsdom does not implement scrollIntoView.
    Element.prototype.scrollIntoView = vi.fn();
    // FrozenMessage (assistant rows) observes intersection to freeze offscreen.
    stubGlobal('IntersectionObserver', NoopIntersectionObserver);
    stubGlobal('requestAnimationFrame', () => 0);
    stubGlobal('cancelAnimationFrame', () => {});
  });
  afterEach(() => {
    unstubAllGlobals();
  });

  test('reveals completion over the section gap and switches off for the next turn', () => {
    const { container } = render(<Harness handleRef={createRef()} />);
    const sections = container.querySelectorAll('[data-frozen-section]');
    const section = sections[0];
    const bar = section.querySelector('[data-turn-end-for]')!;
    expect(bar).toBeTruthy();
    fireEvent.mouseOver(section);
    expect(bar).toHaveAttribute('data-hovered');
    fireEvent.mouseOver(sections[1]);
    expect(bar).not.toHaveAttribute('data-hovered');
  });

  test('does not clip the end-of-turn bar pulled up into the row gap', () => {
    const { container } = render(<Harness handleRef={createRef()} />);
    const bars = container.querySelectorAll('[data-testid="agent-result-card"]');
    expect(bars.length).toBeGreaterThan(0);
    bars.forEach((bar) => {
      // content-visibility implies paint containment, which cut off the part
      // of the bar painted above its row (the -mt-1 pull-up).
      const row = bar.closest('[data-virtual-row-key]')!;
      expect(row).not.toHaveClass('[content-visibility:auto]');
    });
  });

  // The changed files card added 8px of its own under it, so the line under it
  // sat farther from its card than the line under a user's message.
  test('the end-of-turn line sits as close to its card as the line under a user message', () => {
    const { container } = render(<Harness handleRef={createRef()} />);
    const line = container.querySelector('[data-testid="agent-result-card"]')!;
    expect(line.parentElement).toHaveClass('-mt-1');
    expect(line).not.toHaveClass('py-1');
    // The height of the user line's icon buttons (`icon-xs`).
    expect(line.firstElementChild).toHaveClass('min-h-7');
  });

  test('enables browser offscreen skipping from the initial in-flow render', () => {
    const handleRef = createRef<MessageListHandle>();
    const { getByTestId, container } = render(<Harness handleRef={handleRef} />);

    const list = getByTestId('frozen-message-list');
    // In-flow container: flex column, not a positioned virtualizer.
    expect(list.className).not.toMatch(/\b(absolute|relative)\b/);
    expect(list).toHaveClass('flex', 'flex-col');

    const rows = container.querySelectorAll('[data-virtual-row-key]');
    // 10 messages, each assistant with tool calls → at least one row per message.
    expect(rows.length).toBeGreaterThanOrEqual(10);
    // Every non-sticky row participates in the browser's native display
    // locking from first paint; the `auto` intrinsic size retains measured
    // heights after a row has rendered.
    rows.forEach((row) => {
      const el = expectInstance(row, HTMLElement);
      if (el.hasAttribute('data-section-msg-id')) return; // sticky user rows
      if (el.querySelector('[data-testid="agent-result-card"]')) return; // pulled-up bars
      expect(el).toHaveClass('[content-visibility:auto]');
      expect(el).toHaveClass('[contain-intrinsic-size:auto_var(--frozen-row-estimate)]');
      expect(el.style.getPropertyValue('--frozen-row-estimate')).toMatch(/^\d+px$/);
    });
  });

  test('in a grid column no row is skipped offscreen', () => {
    // The browser skips content-visibility rows offscreen sideways too, so a grid
    // column scrolled out and back blinked and could move its scroll position.
    const { container } = render(
      <OffscreenRowSkippingContext.Provider value={false}>
        <Harness handleRef={createRef()} />
      </OffscreenRowSkippingContext.Provider>,
    );
    const rows = container.querySelectorAll('[data-virtual-row-key]');
    expect(rows.length).toBeGreaterThanOrEqual(10);
    rows.forEach((row) => {
      expect(row).not.toHaveClass('[content-visibility:auto]');
    });
  });

  test('in a grid column a sticky user row has no paint layer of its own', () => {
    // The layer avoids a ghost beside rows the browser skips offscreen. A grid
    // column skips none, and one layer per user message of every column cost
    // GPU memory for nothing.
    const { container } = render(
      <OffscreenRowSkippingContext.Provider value={false}>
        <Harness handleRef={createRef()} />
      </OffscreenRowSkippingContext.Provider>,
    );
    const userRows = container.querySelectorAll('[data-section-msg-id]');
    expect(userRows.length).toBeGreaterThan(0);
    userRows.forEach((row) => {
      expect(row).toHaveClass('sticky', 'top-2');
      expect(row.className).not.toContain('translateZ');
    });
  });

  test('a sticky user row is opaque only while its hover footer shows', () => {
    // An always-opaque row painted the footer's reserved strip under the stuck
    // card as a dark band over the rows scrolling beneath it.
    const { container } = render(<Harness handleRef={createRef()} />);
    const userRows = container.querySelectorAll('[data-section-msg-id]');
    expect(userRows.length).toBeGreaterThan(0);
    userRows.forEach((row) => {
      expect(row).not.toHaveClass('bg-background');
      expect(row).toHaveClass('hover:bg-background', 'focus-within:bg-background');
    });
  });

  test("the user's Continue is a divider under the prompt it goes on with, not a card", () => {
    const at = (id: string, role: string, content: string, second: number) => ({
      id,
      role,
      content,
      timestamp: `2026-12-29T00:50:0${second}.000Z`,
    });
    const { container, getByTestId, queryByText } = render(
      <Harness
        handleRef={createRef()}
        messages={[
          at('u1', 'user', 'Fix the parser', 1),
          at('a1', 'assistant', 'Starting', 2),
          at('u2', 'user', 'Continue', 3),
          at('a2', 'assistant', 'Going on', 4),
        ]}
      />,
    );
    expect(getByTestId('auto-resume-u2')).toHaveAttribute('role', 'separator');
    expect(queryByText('Continue')).toBeNull();
    // Only the real prompt sticks to the top, so it stays in view after the divider.
    const headers = [...container.querySelectorAll('[data-section-msg-id]')];
    expect(headers.map((row) => row.getAttribute('data-section-msg-id'))).toEqual(['u1']);
    expect(container.querySelectorAll('[data-frozen-section]')).toHaveLength(1);
  });

  test('expandToItem scrolls to a loaded row (§6.6)', () => {
    const handleRef = createRef<MessageListHandle>();
    const { container } = render(<Harness handleRef={handleRef} />);

    // Any loaded row is mounted in the frozen list, so its data-item-key is
    // queryable and expandToItem can scroll straight to it (window loading for
    // unloaded targets is handled caller-side by store.loadMessagesUntil).
    const row = container.querySelector<HTMLElement>('[data-item-key]');
    expect(row).toBeTruthy();
    const key = row!.getAttribute('data-item-key')!;

    const spy = vi.spyOn(row!, 'scrollIntoView');
    handleRef.current!.expandToItem(key);
    expect(spy).toHaveBeenCalled();
  });

  test('keeps every loaded row text in the DOM for find-in-page (§6.8)', () => {
    const handleRef = createRef<MessageListHandle>();
    const { container } = render(<Harness handleRef={handleRef} />);

    // The very first message (far from the bottom) must still be present in the
    // DOM. `(turn 0)` is the deterministic first user message.
    expect(container.textContent).toContain('(turn 0)');
  });

  test('stamps user rows with a section id and pins them sticky (§6.7)', () => {
    const handleRef = createRef<MessageListHandle>();
    const { container } = render(<Harness handleRef={handleRef} />);
    const userRows = container.querySelectorAll<HTMLElement>('[data-section-msg-id]');
    expect(userRows.length).toBeGreaterThan(0);
    // Native sticky section headers: no per-frame JS, no content-visibility.
    userRows.forEach((row) => {
      expect(row).toHaveClass('sticky', 'top-2');
      // The band above the card is as tall as the gap between rows: taller, it covered
      // the bottom border of the card before it.
      expect(row).toHaveClass('before:h-2');
      expect(row.closest('[data-frozen-section]')?.parentElement).toHaveClass('gap-2');
      expect(row).not.toHaveClass('[content-visibility:auto]');
      // Opaque bg + own paint layer so the stuck header does not ghost/bleed
      // as content scrolls under it.
      expect(row.className).toContain('bg-background');
      expect(row).toHaveClass('[transform:translateZ(0)]');
      // Each header must live inside its OWN section container so it is bounded
      // by that section and scrolls out with it — otherwise sibling stickies
      // pile up at top:0. The header is the section's first element child.
      const section = row.closest('[data-frozen-section]');
      expect(section).toBeTruthy();
      expect(section!.firstElementChild).toBe(row);
    });
  });

  test('groups rows into per-section containers headed by each user message (§6.7)', () => {
    const handleRef = createRef<MessageListHandle>();
    const { container } = render(<Harness handleRef={handleRef} />);
    const sections = container.querySelectorAll('[data-frozen-section]');
    const userRows = container.querySelectorAll('[data-section-msg-id]');
    // One section per user message (the fixture starts with a user message, so
    // there is no headerless leading section).
    expect(sections.length).toBe(userRows.length);
  });

  test('keeps the latest user question visible when it is outside the loaded window', () => {
    const handleRef = createRef<MessageListHandle>();
    const lastUserMessage = {
      id: 'latest-user',
      role: 'user',
      content: 'latest question outside the loaded page',
      timestamp: '2026-01-01T00:00:03.000Z',
    };
    const { getByTestId } = render(
      <Harness
        handleRef={handleRef}
        messages={[
          {
            id: 'older-assistant',
            role: 'assistant',
            content: 'older loaded response',
            timestamp: '2026-01-01T00:00:01.000Z',
          },
        ]}
        lastUserMessage={lastUserMessage}
      />,
    );

    const context = getByTestId('frozen-last-user-context');
    expect(context).toHaveTextContent('latest question outside the loaded page');
    expect(context).toHaveClass('sticky', 'top-2');
  });

  test('a stuck message with images keeps only its bubble in view', () => {
    const image = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'ZmFrZQ==' },
    };
    const user = (id: string, content: string) => ({
      id,
      role: 'user',
      content,
      images: [image],
      timestamp: '2026-01-01T00:00:01.000Z',
    });
    const { container } = render(
      <Harness handleRef={createRef()} messages={[user('both', 'look'), user('only-image', '')]} />,
    );
    const row = (id: string) => container.querySelector(`[data-section-msg-id="${id}"]`);
    // The images' line (64px) scrolls off above the viewport's top.
    expect(row('both')).toHaveClass('sticky', '-top-16');
    expect(row('both')).not.toHaveClass('top-2');
    // With no bubble the image itself stays.
    expect(row('only-image')).toHaveClass('sticky', 'top-2');
  });

  test('keeps the latest question when it is the leading context of a newer page', () => {
    const handleRef = createRef<MessageListHandle>();
    const lastUserMessage = {
      id: 'latest-user',
      role: 'user',
      content: 'latest question before the loaded page',
      timestamp: '2026-01-01T00:00:03.000Z',
    };
    const { getByTestId } = render(
      <Harness
        handleRef={handleRef}
        messages={[
          {
            id: 'newer-assistant',
            role: 'assistant',
            content: 'newer loaded response',
            timestamp: '2026-01-01T00:00:04.000Z',
          },
        ]}
        lastUserMessage={lastUserMessage}
        leadingUserMessage={lastUserMessage}
      />,
    );

    expect(getByTestId('frozen-last-user-context')).toHaveTextContent(
      'latest question before the loaded page',
    );
  });

  test('exposes the message-list handle contract without throwing', () => {
    const handleRef = createRef<MessageListHandle>();
    render(<Harness handleRef={handleRef} />);
    const handle = handleRef.current!;
    expect(handle).toBeTruthy();

    // No layout in jsdom → no visible anchor, but the calls must be safe.
    expect(handle.captureVisibleAnchor()).toBeNull();
    expect(() => handle.captureScrollAnchor()).not.toThrow();
    expect(handle.restoreScrollAnchor()).toBe(false);
    expect(handle.hasHiddenItems()).toBe(false);
    expect(() => handle.expandToItem('msg-0')).not.toThrow();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  test('assistant text has no card around it and no timestamp', () => {
    const { container } = render(<Harness handleRef={createRef()} />);

    const texts = container.querySelectorAll('[data-testid^="assistant-message-"]');
    expect(texts.length).toBeGreaterThan(0);
    texts.forEach((text) => {
      expect(text.textContent).not.toBe('');
      expect(text).not.toHaveClass('rounded-lg', 'border', 'bg-card', 'shadow-sm');
      expect(text.querySelector('.thread-timestamp')).toBeNull();
    });
  });

  test('clicking a user card scrolls to its row', () => {
    const { container } = render(<Harness handleRef={createRef()} />);
    const row = expectInstance(container.querySelector('[data-section-msg-id]'), HTMLElement);
    const scrollIntoView = vi.spyOn(row, 'scrollIntoView');

    fireEvent.click(row.querySelector('[data-testid^="user-message-"]')!);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  test('a streamed chunk re-renders the row that changed, not the whole thread', () => {
    const fx = makeLongThread({ messageCount: 10, seed: 5, toolCallRatio: 1 });
    const { rerender } = render(<StableHarness messages={fx.messages} />);
    userCardRenders.clear();

    const last = fx.messages[fx.messages.length - 1];
    const streamed = [...fx.messages.slice(0, -1), { ...last, content: `${last.content} more` }];
    rerender(<StableHarness messages={streamed} />);

    const rerendered = [...userCardRenders.entries()].filter(
      ([content]) => content !== `${last.content} more`,
    );
    expect(rerendered).toEqual([]);
  });

  test('anchors to the first visible row, not to the stuck section header', () => {
    const handleRef = createRef<MessageListHandle>();
    const { container } = render(<Harness handleRef={handleRef} />);
    const viewport = container.querySelector('.overflow-auto')!;
    placeAt(viewport, 100, 700);

    const sections = container.querySelectorAll('[data-frozen-section]');
    // The first section is above the viewport, the second one covers it.
    placeAt(sections[0], -900, 40);
    placeAt(sections[1], 40, 2000);
    for (const row of sections[0].querySelectorAll('[data-virtual-row-key]')) {
      placeAt(row, -900, 40);
    }
    const rows = [...sections[1].querySelectorAll<HTMLElement>('[data-virtual-row-key]')];
    const [header, ...content] = rows;
    expect(header.hasAttribute('data-section-msg-id')).toBe(true);
    // The header is stuck at the viewport's top while the user reads further down.
    placeAt(header, 100, 160);
    placeAt(content[0], 60, 90);
    placeAt(content[1], 90, 500);
    for (const row of content.slice(2)) placeAt(row, 500, 2000);

    expect(handleRef.current!.captureVisibleAnchor()).toEqual({
      key: content[1].dataset.virtualRowKey!,
      offsetFromViewportTop: -10,
    });
  });

  describe('opening a long thread', () => {
    const long = makeLongThread({ messageCount: 120, seed: 9, toolCallRatio: 0 });

    test('only the last rows are mounted; one spacer stands in for the earlier ones', () => {
      const { container } = render(
        <Harness
          handleRef={createRef<MessageListHandle>()}
          messages={long.messages}
          viewportHeight={0}
        />,
      );

      // jsdom gives the viewport no size, so the list mounts the rows a thread
      // opens on. Mounting every loaded row held 140,000 elements in a thread
      // of 3,000 rows.
      const rows = [...container.querySelectorAll<HTMLElement>('[data-virtual-row-key]')];
      // The header of the first mounted row's section is mounted with them.
      expect(rows.length).toBeGreaterThanOrEqual(ROWS_MOUNTED_WITHOUT_VIEWPORT);
      expect(rows.length).toBeLessThanOrEqual(ROWS_MOUNTED_WITHOUT_VIEWPORT + 1);
      expect(rows.every((row) => row.dataset.index !== undefined)).toBe(true);
      expect(container.textContent).not.toContain('(turn 0)');
      expect(container.textContent).toContain(long.messages.at(-1)!.content);

      const spacers = [...container.querySelectorAll<HTMLElement>('[data-unmounted-rows]')];
      expect(spacers.length).toBeGreaterThan(0);
      expect(
        spacers.every(
          (spacer) =>
            spacer.childElementCount === 0 &&
            Number.parseFloat(spacer.style.getPropertyValue('--unmounted-rows-height')) > 0,
        ),
      ).toBe(true);
      // The first spacer covers every row before the mounted ones.
      expect(
        container.querySelector('[data-testid="frozen-message-list"]')!.firstElementChild,
      ).toBe(spacers[0]);
    });

    test('a grid column mounts only the last rows too, at a fixed height per unmounted row', () => {
      const { container } = render(
        <OffscreenRowSkippingContext.Provider value={false}>
          <Harness
            handleRef={createRef<MessageListHandle>()}
            messages={long.messages}
            viewportHeight={0}
          />
        </OffscreenRowSkippingContext.Provider>,
      );

      // Six columns that mounted every row held 950 rows and 45,000 elements.
      const rows = container.querySelectorAll('[data-virtual-row-key]');
      expect(rows.length).toBeLessThanOrEqual(ROWS_MOUNTED_WITHOUT_VIEWPORT + 1);
      expect(container.textContent).not.toContain('(turn 0)');
      const spacer = container.querySelector<HTMLElement>('[data-unmounted-rows]')!;
      expect(
        Number.parseFloat(spacer.style.getPropertyValue('--unmounted-rows-height')),
      ).toBeGreaterThan(0);
    });

    test('a short thread is rendered whole', () => {
      const { container } = render(<Harness handleRef={createRef<MessageListHandle>()} />);

      expect(container.querySelector('[data-unmounted-rows]')).toBeNull();
    });
  });
});
