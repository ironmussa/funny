/**
 * The pane toggles: one button fixed at each top corner of the views' area,
 * which does not move when its pane hides, and the headers under them, which
 * make room.
 */

import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { cornerClearance } from '@/components/pane-corners/corner-clearance';
import { PaneToggles } from '@/components/pane-corners/PaneToggles';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useUIStore } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

import { renderWithProviders } from '../helpers/render';

class FakeObserver {
  static all: FakeObserver[] = [];
  targets = new Set<Element>();
  constructor(
    private callback: (entries: unknown[]) => void,
    readonly options: { rootMargin: string },
  ) {
    FakeObserver.all.push(this);
  }
  observe(el: Element) {
    this.targets.add(el);
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
  }
  report(target: Element, width: number) {
    this.callback([{ target, isIntersecting: true, intersectionRect: { width, height: width } }]);
  }
}

/** Reports an element's size as soon as it is observed, as browsers do. */
class FakeResizeObserver {
  constructor(private readonly report: () => void) {}
  observe() {
    this.report();
  }
  unobserve() {}
  disconnect() {}
}

const original = globalThis.IntersectionObserver;
const originalResize = globalThis.ResizeObserver;

beforeEach(() => {
  FakeObserver.all = [];
  (globalThis as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver;
  (globalThis as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
  useNavigatorStore.getState().setHidden(false);
  useWorkbenchStore.setState({ enabled: true, shown: true });
  useUIStore.setState({ analyticsOpen: false, automationInboxOpen: false, testRunnerOpen: false });
});
afterEach(() => {
  globalThis.IntersectionObserver = original;
  globalThis.ResizeObserver = originalResize;
});

function renderToggles(route = '/') {
  return renderWithProviders(
    <div className="relative">
      <div ref={cornerClearance} data-testid="header" />
      <PaneToggles />
    </div>,
    { route, threadId: null },
  );
}

const cornerOf = (testId: string) => screen.getByTestId(testId).parentElement;

/** The live observer of a corner: the left one cuts the region from the right. */
function watching(header: Element, corner: 'left' | 'right') {
  const live = FakeObserver.all.filter((o) => o.targets.has(header));
  return live.find((o) => o.options.rootMargin.endsWith(' 0px') === (corner === 'left'));
}

describe('the buttons', () => {
  test('the left one hides and shows the left pane from the same corner, and is remembered', () => {
    renderToggles();
    const left = screen.getByTestId('navigator-toggle');
    expect(left).toHaveAttribute('aria-pressed', 'true');
    expect(cornerOf('navigator-toggle')).toHaveClass('left-0', 'top-0');
    fireEvent.click(left);
    expect(useNavigatorStore.getState().hidden).toBe(true);
    expect(localStorage.getItem('funny:navigator-hidden')).toBe('true');
    // The same element, in the same corner.
    expect(screen.getByTestId('navigator-toggle')).toBe(left);
    expect(cornerOf('navigator-toggle')).toHaveClass('left-0', 'top-0');
    fireEvent.click(left);
    expect(useNavigatorStore.getState().hidden).toBe(false);
  });

  test('the right one stays at its corner when the workbench is hidden', () => {
    renderToggles();
    const right = screen.getByTestId('workbench-toggle');
    expect(right).toHaveAttribute('aria-label', 'Hide tools');
    act(() => useWorkbenchStore.setState({ shown: false }));
    expect(screen.getByTestId('workbench-toggle')).toBe(right);
    expect(right).toHaveAttribute('aria-label', 'Show tools');
    expect(cornerOf('workbench-toggle')).toHaveClass('right-0', 'top-0');
  });

  test('a single view has neither', () => {
    useUIStore.setState({ analyticsOpen: true });
    renderToggles('/analytics');
    expect(screen.queryByTestId('navigator-toggle')).toBeNull();
    expect(screen.queryByTestId('workbench-toggle')).toBeNull();
  });

  test.each(['/kanban', '/factory'])('the board of %s, filling the window, has neither', (path) => {
    renderToggles(path);
    expect(screen.queryByTestId('navigator-toggle')).toBeNull();
    expect(screen.queryByTestId('workbench-toggle')).toBeNull();
  });

  test('a run open beside the inbox keeps the left one and has no tools', () => {
    renderToggles('/projects/p1/threads/t1?left=inbox');
    expect(screen.getByTestId('navigator-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('workbench-toggle')).toBeNull();
  });
});

describe('the header under a corner', () => {
  test('makes room at the end under the button, and only there', () => {
    renderToggles();
    const header = screen.getByTestId('header');
    act(() => watching(header, 'right')?.report(header, 36));
    expect(header).toHaveAttribute('data-corner-right');
    expect(header).not.toHaveAttribute('data-corner-left');
    act(() => watching(header, 'left')?.report(header, 36));
    expect(header).toHaveAttribute('data-corner-left');
    // It only touches the corner now: no room needed.
    act(() => watching(header, 'right')?.report(header, 0));
    expect(header).not.toHaveAttribute('data-corner-right');
  });

  test('takes the room back when the button goes away', () => {
    renderToggles();
    const header = screen.getByTestId('header');
    act(() => watching(header, 'right')?.report(header, 36));
    act(() => useWorkbenchStore.setState({ enabled: false }));
    expect(header).not.toHaveAttribute('data-corner-right');
  });
});
