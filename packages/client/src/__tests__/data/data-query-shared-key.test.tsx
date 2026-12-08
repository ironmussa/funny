import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { render, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';

import { sharedObserverCountForTest, useDataQueries, useDataQuery } from '@/data/hooks';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

beforeEach(() => installTestDataLayer());
afterEach(() => resetTestDataLayer());

const key = ['shared-key-test'] as const;
let calls = 0;
const queryFn = () => {
  calls += 1;
  return Promise.resolve({ value: 'loaded' });
};

function Fetching() {
  const { data } = useDataQuery({ queryKey: key, queryFn, staleTime: 10_000 });
  return <span data-testid="fetching">{data?.value ?? 'none'}</span>;
}

function CacheOnly() {
  const { data } = useDataQuery({ queryKey: key, queryFn, staleTime: 10_000, enabled: false });
  return <span data-testid="cache-only">{data?.value ?? 'none'}</span>;
}

describe('useDataQuery on a shared key', () => {
  // Regression: one observer was shared per key, so a cache-only reader
  // (enabled: false, e.g. the sidebar's current-branch label) and a fetching
  // reader of the same key reset each other's options on every render, which
  // ended in "Maximum update depth exceeded" (the factory's base branch setting).
  test('a cache-only reader and a fetching reader settle together', async () => {
    calls = 0;
    const view = render(
      <>
        <CacheOnly />
        <Fetching />
      </>,
    );
    await waitFor(() => expect(view.getByTestId('fetching').textContent).toBe('loaded'));
    expect(view.getByTestId('cache-only').textContent).toBe('loaded');
    expect(calls).toBe(1);
  });
});

describe('shared observers', () => {
  // Regression: the observer map only grew, so every key a component had ever
  // read kept its observer, and through it its query and data, until logout.
  test('a key drops its observer when its last reader unmounts, StrictMode included', async () => {
    const layer = installTestDataLayer();
    const view = render(
      <StrictMode>
        <Fetching />
        <Fetching />
        <Queries />
      </StrictMode>,
    );
    await waitFor(() => expect(view.getAllByTestId('fetching')[0].textContent).toBe('loaded'));
    // One observer per key, shared by both readers, plus the queries observer.
    expect(sharedObserverCountForTest(layer.queryClient)).toBe(2);

    view.unmount();
    expect(sharedObserverCountForTest(layer.queryClient)).toBe(0);
  });
});

function Queries() {
  const results = useDataQueries([{ queryKey: ['shared-queries-test'], queryFn }]);
  return <span data-testid="queries">{results[0]?.data?.value ?? 'none'}</span>;
}
