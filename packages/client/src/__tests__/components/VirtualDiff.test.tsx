import { describe, expect, test, setDefaultTimeout } from 'bun:test';

import { act, fireEvent, render, screen } from '@testing-library/react';

import { VirtualDiff } from '@/components/VirtualDiff';

import { flushAsyncUpdates } from '../helpers/render';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

const SIMPLE_DIFF = `diff --git a/src/example.ts b/src/example.ts
--- a/src/example.ts
+++ b/src/example.ts
@@ -1 +1 @@
-const value = 'old';
+const value = 'new';
`;

describe('VirtualDiff', () => {
  test('keeps visible scrollbars without global scroll masks', async () => {
    render(<VirtualDiff unifiedDiff={SIMPLE_DIFF} viewMode="split" />);
    // Syntax highlighting loads on mount.
    await flushAsyncUpdates();

    expect(screen.getByTestId('diff-scroll-area')).toHaveClass(
      'scroll-fade-none',
      'scrollbar-visible',
    );
    expect(screen.getByTestId('diff-scroll-area')).toHaveClass('[scrollbar-gutter:stable]');
    expect(screen.getByTestId('diff-h-scrollbar')).toHaveClass(
      'scroll-fade-none',
      'scrollbar-visible',
    );
    expect(screen.getByTestId('diff-scroll-frame')).toHaveStyle({
      '--diff-scrollbar-gutter': '12px',
    });
    expect(screen.queryByTestId('diff-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-fade-bottom')).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-fade-left')).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-fade-right')).not.toBeInTheDocument();
  });

  test('applies scroll-fade-xy on unified inline diffs when edgeFade is enabled', async () => {
    render(<VirtualDiff unifiedDiff={SIMPLE_DIFF} viewMode="unified" edgeFade />);
    await flushAsyncUpdates();

    expect(screen.getByTestId('diff-scroll-area')).toHaveClass('scroll-fade-xy');
    // The fade is drawn by the scroller's frame: a mask on the scroller made scrolling slow.
    expect(screen.getByTestId('diff-scroll-frame')).toHaveClass('scroll-fade-frame');
    expect(screen.getByTestId('diff-scroll-area')).not.toHaveClass('scroll-fade-none');
  });

  test('positions rows with top, not translateY, so tinted rows have no seams', async () => {
    // A translated row lands on half a device pixel at a fractional DPR (125% / 150%)
    // and is painted with antialiased edges: a dark line between two +/- rows.
    // jsdom has no layout: give elements a size so the virtualizer mounts rows.
    const proto = HTMLElement.prototype;
    const height = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
    const width = Object.getOwnPropertyDescriptor(proto, 'clientWidth');
    Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 400 });
    Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => 800 });
    try {
      render(<VirtualDiff unifiedDiff={SIMPLE_DIFF} viewMode="unified" />);
      await flushAsyncUpdates();

      const rows = screen.getAllByTestId('diff-virtual-row');
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row).toHaveClass('top-[var(--vdiff-item-top)]');
        expect(row.className).not.toMatch(/translate/);
      }
    } finally {
      if (height) Object.defineProperty(proto, 'clientHeight', height);
      if (width) Object.defineProperty(proto, 'clientWidth', width);
    }
  });

  test('unified rows take their width from the longest line, not from an estimate', async () => {
    // An estimated pixel width fell short of the rendered text (the measuring font
    // was not the diff's font), so the +/- backgrounds ended before the end of the
    // horizontal scroll. The browser sizes the rows container from the longest line.
    const diff = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,2 +1,2 @@
-short
+short too
 a context line that is much longer than the changed ones around it
`;
    render(<VirtualDiff unifiedDiff={diff} viewMode="unified" />);
    await flushAsyncUpdates();

    const sizer = screen.getByTestId('diff-width-sizer');
    expect(sizer).toHaveTextContent(
      'a context line that is much longer than the changed ones around it',
    );
    expect(sizer).toHaveClass('font-mono', 'whitespace-pre', 'invisible', 'h-0');
    const container = sizer.parentElement!;
    expect(container).toHaveClass('w-max', 'min-w-full');
    expect(container.getAttribute('style') ?? '').not.toContain('--vdiff-content-width');
  });

  test('unified rows are as wide as the label a conflict marker shows', async () => {
    // The row shows `── Incoming Change (…) ──`, longer than the raw `>>>>>>> …`: sized
    // from the raw text, the backgrounds ended before the end of the scroll.
    const diff = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,1 +1,6 @@
 before
+<<<<<<< HEAD
+ours
+=======
+theirs
+>>>>>>> feature/a-branch-with-a-rather-long-name
`;
    render(<VirtualDiff unifiedDiff={diff} viewMode="unified" />);
    await flushAsyncUpdates();

    expect(screen.getByTestId('diff-width-sizer')).toHaveTextContent(
      '── Incoming Change (feature/a-branch-with-a-rather-long-name) ──',
    );
  });

  test('split rows keep the visible width and have no sizer', async () => {
    render(<VirtualDiff unifiedDiff={SIMPLE_DIFF} viewMode="split" />);
    await flushAsyncUpdates();
    expect(screen.queryByTestId('diff-width-sizer')).not.toBeInTheDocument();
  });

  test('does not render vertical edge fades while scrolling', async () => {
    render(<VirtualDiff unifiedDiff={SIMPLE_DIFF} viewMode="split" />);

    const scrollArea = screen.getByTestId('diff-scroll-area');
    Object.defineProperty(scrollArea, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(scrollArea, 'scrollHeight', { configurable: true, value: 220 });
    Object.defineProperty(scrollArea, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0,
    });

    fireEvent.scroll(scrollArea);
    expect(screen.queryByTestId('diff-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-fade-bottom')).not.toBeInTheDocument();

    scrollArea.scrollTop = 40;
    fireEvent.scroll(scrollArea);
    expect(screen.queryByTestId('diff-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-fade-bottom')).not.toBeInTheDocument();

    scrollArea.scrollTop = 120;
    fireEvent.scroll(scrollArea);
    expect(screen.queryByTestId('diff-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-fade-bottom')).not.toBeInTheDocument();

    // Let the virtualizer's scroll-end reset (150ms) fire while mounted; left
    // pending, it runs after the jsdom teardown and fails the run.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(screen.queryByTestId('diff-fade-top')).not.toBeInTheDocument();
    expect(screen.queryByTestId('diff-fade-bottom')).not.toBeInTheDocument();
  });
});
