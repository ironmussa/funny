import { afterEach, beforeEach, expect, test } from 'bun:test';

import { act, render } from '@testing-library/react';
import { useRef } from 'react';

import { useHasAppeared } from '@/components/live-columns/use-has-appeared';

let report: ((isIntersecting: boolean) => void) | null = null;

class FakeObserver {
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    report = (isIntersecting) => callback([{ isIntersecting }]);
  }
  observe() {}
  disconnect() {
    report = null;
  }
}

const original = globalThis.IntersectionObserver;
beforeEach(() => {
  (globalThis as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver;
});
afterEach(() => {
  globalThis.IntersectionObserver = original;
  report = null;
});

function Column({ selected = false }: { selected?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const appeared = useHasAppeared(ref, selected);
  return appeared ? <p>conversation</p> : <div ref={ref}>loading</div>;
}

test('a column mounts the first time it is on screen, and stays', () => {
  const { container } = render(<Column />);
  act(() => report?.(false));
  expect(container.textContent).toBe('loading');
  act(() => report?.(true));
  expect(container.textContent).toBe('conversation');
  // Nothing watches it any more: scrolled away, it stays mounted.
  expect(report).toBeNull();
});

test('the selected column mounts at once and stays when another is selected', () => {
  const { container, rerender } = render(<Column selected />);
  expect(container.textContent).toBe('conversation');
  rerender(<Column />);
  expect(container.textContent).toBe('conversation');
});

test('a column out of view mounts when it is selected', () => {
  const { container, rerender } = render(<Column />);
  expect(container.textContent).toBe('loading');
  rerender(<Column selected />);
  expect(container.textContent).toBe('conversation');
});
