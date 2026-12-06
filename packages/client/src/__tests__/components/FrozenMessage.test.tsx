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
import { act, render } from '@testing-library/react';
import { useEffect, useState } from 'react';

import {
  createNearObserver,
  FrozenViewerContext,
} from '@/components/thread/frozen-message-context';
import { FrozenMessage } from '@/components/thread/FrozenMessage';

import { buildIntersectionEntry } from '../helpers/builders-components';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

// Track live Sätteri mounts so we can prove the fiber tree is dropped
// when frozen (the memory goal), rather than relying on DOM text (the captured
// static HTML legitimately still contains the rendered markup).
const live = (() => ({ mounts: 0, totalMounts: 0 }))();
// A message whose content says `[slow]` shows its loading text until this runs.
const slow = (() => ({ finish: () => {} }))();
mock.module('@/components/thread/MessageContent', () => ({
  MessageContent: ({ content }: { content: string }) => {
    useEffect(() => {
      live.mounts += 1;
      live.totalMounts += 1;
      return () => {
        live.mounts -= 1;
      };
    }, []);
    const [compiled, setCompiled] = useState(!content.includes('[slow]'));
    slow.finish = () => setCompiled(true);
    if (!compiled) return <span>loading: {content}</span>;
    return (
      <div data-testid="satteri-markdown">
        <div data-testid="live-md">rendered: {content}</div>
        {content.includes('[pdf]') && <canvas data-testid="live-canvas" />}
      </div>
    );
  },
}));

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

function setIntersecting(isIntersecting: boolean) {
  for (const o of observers) {
    for (const target of o.targets) {
      o.cb([buildIntersectionEntry({ target, isIntersecting })], o.self);
    }
  }
}

const sharedViewer = { scrollRootRef: { current: null }, observeNear: createNearObserver() };

describe('FrozenMessage', () => {
  beforeEach(() => {
    observers.length = 0;
    stubGlobal('IntersectionObserver', MockIntersectionObserver);
    // Run rAF synchronously so the post-mount capture pass is deterministic.
    stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    stubGlobal('cancelAnimationFrame', () => {});
  });
  afterEach(() => {
    unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('renders live markdown initially', () => {
    live.mounts = 0;
    const { getByTestId } = render(<FrozenMessage content="hello world" />);
    const el = getByTestId('frozen-message');
    expect(el.dataset.frozen).toBe('false');
    expect(getByTestId('live-md').textContent).toContain('hello world');
    expect(live.mounts).toBe(1);
  });

  test('freezes offscreen: keeps the HTML but drops the live Sätteri tree', () => {
    live.mounts = 0;
    const { getByTestId } = render(<FrozenMessage content="freeze me" />);
    expect(live.mounts).toBe(1);

    act(() => setIntersecting(false));

    const el = getByTestId('frozen-message');
    expect(el.dataset.frozen).toBe('true');
    // Text stays in the DOM (find-in-page reaches it), but the live subtree
    // unmounted — the memory win without losing Ctrl+F (§6.8).
    expect(el.innerHTML).toContain('freeze me');
    expect(el.textContent).toContain('freeze me');
    expect(live.mounts).toBe(0);
  });

  // Regression: an offscreen row whose markdown was still compiling asked
  // again every 16 ms (380 rows: thousands of timers a second on thread open).
  test('a row waiting for its markdown sets no timer, and freezes when it arrives', async () => {
    const timers = vi.spyOn(window, 'setTimeout');
    const { getByTestId } = render(<FrozenMessage content="late [slow]" />);

    act(() => setIntersecting(false));
    expect(getByTestId('frozen-message').dataset.frozen).toBe('false');
    expect(timers).not.toHaveBeenCalled();

    // The mutation observer reports after the render that added the markdown.
    await act(async () => {
      slow.finish();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(getByTestId('frozen-message').dataset.frozen).toBe('true');
    expect(getByTestId('frozen-message').innerHTML).toContain('late [slow]');
    expect(timers).not.toHaveBeenCalled();
  });

  test('a message showing live media (a PDF canvas) stays live offscreen', () => {
    // Freezing would capture a blank canvas and rehydrating would load the PDF again.
    live.mounts = 0;
    const { getByTestId } = render(<FrozenMessage content="here is the [pdf]" />);
    act(() => setIntersecting(false));
    expect(getByTestId('frozen-message').dataset.frozen).toBe('false');
    expect(getByTestId('live-canvas')).toBeTruthy();
    expect(live.mounts).toBe(1);
  });

  test('rehydrates to live React when scrolled back near', () => {
    live.mounts = 0;
    const { getByTestId } = render(<FrozenMessage content="round trip" />);

    act(() => setIntersecting(false));
    expect(getByTestId('frozen-message').dataset.frozen).toBe('true');
    expect(live.mounts).toBe(0);

    act(() => setIntersecting(true));
    expect(getByTestId('frozen-message').dataset.frozen).toBe('false');
    expect(live.mounts).toBe(1);
  });

  test('drops all 500 live markdown trees after they leave the viewport', () => {
    live.mounts = 0;
    const messages = Array.from({ length: 500 }, (_, index) => `message ${index}`);
    const { container } = render(
      <>
        {messages.map((content) => (
          <FrozenMessage key={content} content={content} />
        ))}
      </>,
    );

    expect(live.mounts).toBe(500);
    act(() => setIntersecting(false));

    expect(live.mounts).toBe(0);
    expect(container.querySelectorAll('[data-frozen="true"]')).toHaveLength(500);
  });

  test('retains the live row height while replacing it with static HTML', () => {
    live.mounts = 0;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      bottom: 96,
      height: 96,
      left: 0,
      right: 0,
      toJSON: () => ({}),
      top: 0,
      width: 800,
      x: 0,
      y: 0,
    });
    const { getByTestId } = render(<FrozenMessage content="stable height" />);

    act(() => setIntersecting(false));

    const frozen = getByTestId('frozen-message');
    expect(frozen).toHaveClass('h-[var(--frozen-message-height)]');
    expect(frozen.style.getPropertyValue('--frozen-message-height')).toBe('96px');
  });

  test('keeps the live markdown tree mounted when the content changes', () => {
    live.mounts = 0;
    live.totalMounts = 0;
    const { getByTestId, rerender } = render(<FrozenMessage content="streaming" />);

    rerender(<FrozenMessage content="streaming a" />);
    rerender(<FrozenMessage content="streaming a reply" />);

    // A streamed chunk updates the tree in place: a remount per chunk is a
    // full markdown mount per chunk.
    expect(live.totalMounts).toBe(1);
    expect(getByTestId('live-md').textContent).toContain('streaming a reply');
  });

  test('shares one observer between the messages of a list', () => {
    render(
      <FrozenViewerContext.Provider value={sharedViewer}>
        <FrozenMessage content="one" />
        <FrozenMessage content="two" />
        <FrozenMessage content="three" />
      </FrozenViewerContext.Provider>,
    );

    expect(observers).toHaveLength(1);
    expect(observers[0].targets).toHaveLength(3);
  });

  test('a frozen row whose content changes shows the new content, then freezes it', async () => {
    live.mounts = 0;
    const { getByTestId, rerender } = render(<FrozenMessage content="first version" />);
    act(() => setIntersecting(false));
    expect(getByTestId('frozen-message').dataset.frozen).toBe('true');

    rerender(<FrozenMessage content="second version" />);
    // Never the markup captured from the older content.
    const el = getByTestId('frozen-message');
    expect(el.dataset.frozen).toBe('false');
    expect(el.textContent).toContain('second version');
    expect(el.textContent).not.toContain('first version');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    const refrozen = getByTestId('frozen-message');
    expect(refrozen.dataset.frozen).toBe('true');
    expect(refrozen.textContent).toContain('second version');
    expect(live.mounts).toBe(0);
  });
});
