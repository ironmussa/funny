import { afterEach, expect, test } from 'bun:test';

import { act, cleanup, render } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';

import {
  afterColumnArrivals,
  MAX_ARRIVAL_WAIT_MS,
  useColumnArrival,
} from '@/components/live-columns/column-arrival';

const renders: boolean[] = [];

function Column({ landed }: { landed: boolean }) {
  const arrived = useColumnArrival(landed);
  renders.push(arrived);
  return <div>{arrived ? 'conversation' : 'loading'}</div>;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, MAX_ARRIVAL_WAIT_MS + 300));
  });

afterEach(() => {
  cleanup();
  renders.length = 0;
});

test('a thread that lands is mounted by a later render than the one that landed it', () => {
  const view = render(<Column landed={false} />);
  renders.length = 0;
  view.rerender(<Column landed />);
  expect(renders[0]).toBe(false);
  expect(renders.at(-1)).toBe(true);
  expect(view.container.textContent).toBe('conversation');
});

test('a column whose thread is already loaded shows it at once', () => {
  render(<Column landed />);
  expect(renders).toEqual([true]);
});

test('a column that unloads its thread goes back to loading at once', () => {
  const view = render(<Column landed />);
  view.rerender(<Column landed={false} />);
  expect(view.container.textContent).toBe('loading');
});

test('with no column arriving, what waits runs at once', () => {
  let ran = false;
  afterColumnArrivals(() => (ran = true));
  expect(ran).toBe(true);
});

test('what waits for an arrival runs once it is over, not during its commit', async () => {
  const order: string[] = [];
  function Probe({ landed }: { landed: boolean }) {
    const arrived = useColumnArrival(landed);
    useEffect(() => {
      // Asked while the column mounts, as the landing queue does.
      if (landed && !arrived) afterColumnArrivals(() => order.push('next landing'));
      if (landed && arrived) order.push('mounted');
    }, [landed, arrived]);
    return null;
  }
  const view = render(<Probe landed={false} />);
  view.rerender(<Probe landed />);
  expect(order).toEqual(['mounted']);
  await settle();
  expect(order).toEqual(['mounted', 'next landing']);
});

test('a column removed while it mounts does not hold the others', async () => {
  const view = render(
    <StrictMode>
      <Column landed={false} />
    </StrictMode>,
  );
  view.rerender(
    <StrictMode>
      <Column landed />
    </StrictMode>,
  );
  view.unmount();
  let ran = false;
  afterColumnArrivals(() => (ran = true));
  await settle();
  expect(ran).toBe(true);
});
