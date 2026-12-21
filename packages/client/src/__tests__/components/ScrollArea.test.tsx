import { describe, expect, test, vi } from 'bun:test';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';

import { ScrollArea } from '@/components/ui/scroll-area';

/** Base UI's ScrollArea measures itself on a later tick: let that land inside act. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

describe('ScrollArea', () => {
  test('does not apply fade-mask viewport classes by default', async () => {
    const { container } = render(
      <ScrollArea viewportProps={{ className: 'test-scroll-area-viewport' }}>
        <div>Content</div>
      </ScrollArea>,
    );
    await settle();

    const viewport = container.querySelector<HTMLDivElement>('.test-scroll-area-viewport')!;
    expect(viewport.className).not.toContain('fade-');
    expect(screen.queryByTestId('scroll-area-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scroll-area-fade-bottom')).not.toBeInTheDocument();
  });

  test('edgeFade fades the viewport with the CSS-only scroll fade, no overlay elements', async () => {
    const { container } = render(
      <ScrollArea edgeFade viewportProps={{ className: 'test-scroll-area-viewport' }}>
        <div>Content</div>
      </ScrollArea>,
    );
    await settle();

    const viewport = container.querySelector<HTMLDivElement>('.test-scroll-area-viewport')!;
    expect(viewport.className).toContain('scroll-fade-y');
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 220 });
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0,
    });

    fireEvent.scroll(viewport);
    expect(screen.queryByTestId('scroll-area-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scroll-area-fade-bottom')).not.toBeInTheDocument();

    viewport.scrollTop = 40;
    fireEvent.scroll(viewport);
    expect(screen.queryByTestId('scroll-area-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scroll-area-fade-bottom')).not.toBeInTheDocument();

    viewport.scrollTop = 120;
    fireEvent.scroll(viewport);
    expect(screen.queryByTestId('scroll-area-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('scroll-area-fade-bottom')).not.toBeInTheDocument();
  });

  // Base UI renders the content straight inside the viewport (Radix wrapped it in
  // its own div): a viewport rule on `> div` would restyle the caller's content,
  // e.g. turn a tool card's flex header into a block and wrap its buttons.
  test("leaves the display of the viewport's children to the caller", async () => {
    const { container } = render(
      <ScrollArea viewportProps={{ className: 'test-scroll-area-viewport' }}>
        <div data-testid="scroll-area-child" className="flex">
          Content
        </div>
      </ScrollArea>,
    );
    await settle();

    const viewport = container.querySelector<HTMLDivElement>('.test-scroll-area-viewport')!;
    expect(screen.getByTestId('scroll-area-child').parentElement).toBe(viewport);
    expect(viewport.className).not.toContain('[&>div]');
  });

  test('forwards viewport refs and clears them on unmount', async () => {
    const objectRef = createRef<HTMLDivElement>();
    const callbackRef = vi.fn<(node: HTMLDivElement | null) => void>();

    const { unmount, rerender } = render(
      <ScrollArea viewportRef={objectRef}>
        <div>Content</div>
      </ScrollArea>,
    );
    await settle();

    expect(objectRef.current).toBeInstanceOf(HTMLDivElement);

    rerender(
      <ScrollArea viewportRef={callbackRef}>
        <div>Content</div>
      </ScrollArea>,
    );

    expect(objectRef.current).toBeNull();
    expect(callbackRef).toHaveBeenLastCalledWith(expect.any(HTMLDivElement));

    unmount();
    expect(callbackRef).toHaveBeenLastCalledWith(null);
  });
});
