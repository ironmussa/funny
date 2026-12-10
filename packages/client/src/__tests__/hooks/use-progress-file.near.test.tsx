// Regression: a page load read the progress file of every finished check its
// transcripts mounted (55 reads, 14 in flight at once against a limit of 16),
// most of them far above the fold. A card now reads its file once it is near
// the visible area.
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, render, renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({ readFile: vi.fn() }))();
mock.module('@/lib/api/system', () => ({ systemApi: { readFile: api.readFile } }));

import { useNearViewport } from '@/hooks/use-near-viewport';
import { useProgressFile } from '@/hooks/use-progress-file';

interface Run {
  status: 'running' | 'done';
}

const parse = (raw: string) => ({ ok: true as const, value: JSON.parse(raw) as Run });
const isRunning = (run: Run) => run.status === 'running';
const PATH = '/tmp/checks/run-near.json';

type Notify = (entries: { isIntersecting: boolean }[]) => void;
const observers: { notify: Notify; disconnected: boolean }[] = [];
const realObserver = globalThis.IntersectionObserver;

class FakeObserver {
  private readonly entry: { notify: Notify; disconnected: boolean };
  constructor(notify: Notify) {
    this.entry = { notify, disconnected: false };
    observers.push(this.entry);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    this.entry.disconnected = true;
  }
}

function Card() {
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const state = useProgressFile(PATH, parse, isRunning, near);
  return <div ref={ref}>{state.kind}</div>;
}

beforeEach(() => {
  vi.clearAllMocks();
  observers.length = 0;
  installTestDataLayer();
  api.readFile.mockImplementation(() => okAsync({ content: '{"status":"done"}' }));
});
afterEach(() => {
  resetTestDataLayer();
  Object.assign(globalThis, { IntersectionObserver: realObserver });
});

describe('a progress card far from the visible area', () => {
  test('reads nothing until it comes near, then reads once', async () => {
    // The hook only constructs, observes and disconnects the observer.
    Object.assign(globalThis, { IntersectionObserver: FakeObserver });
    const view = render(<Card />);
    await Promise.resolve();

    expect(api.readFile).not.toHaveBeenCalled();
    expect(view.container.textContent).toBe('loading');

    act(() => observers[0].notify([{ isIntersecting: false }]));
    expect(api.readFile).not.toHaveBeenCalled();

    act(() => observers[0].notify([{ isIntersecting: true }]));
    await waitFor(() => expect(view.container.textContent).toBe('ready'));
    expect(api.readFile).toHaveBeenCalledTimes(1);
    expect(observers[0].disconnected).toBe(true);
  });

  test('a disabled read stays loading and asks nothing', async () => {
    const { result } = renderHook(() => useProgressFile(PATH, parse, isRunning, false));
    await Promise.resolve();
    expect(result.current.kind).toBe('loading');
    expect(api.readFile).not.toHaveBeenCalled();
  });

  // Regression: a second run of the same check first showed the previous run's
  // cached result (no observed element), then its own loading block. The
  // observer was only set up at mount, so the block never read its file and
  // its spinner stayed still on screen.
  test('observes an element that mounts after the first render', async () => {
    Object.assign(globalThis, { IntersectionObserver: FakeObserver });
    function Late({ show }: { show: boolean }) {
      const [ref, near] = useNearViewport<HTMLDivElement>();
      return show ? <div ref={ref}>{String(near)}</div> : <span>cached</span>;
    }
    const view = render(<Late show={false} />);
    expect(observers).toHaveLength(0);

    view.rerender(<Late show />);
    expect(observers).toHaveLength(1);
    act(() => observers[0].notify([{ isIntersecting: true }]));
    expect(view.container.textContent).toBe('true');
  });
});
