import { describe, expect, test } from 'bun:test';

import type { StoreApi } from 'zustand';

import { createHotStore } from './hot-store';

interface Counter {
  count: number;
  label?: string;
  add: () => void;
}

const adding = (step: number) => (set: StoreApi<Counter>['setState']) => ({
  add: () => set((state) => ({ count: state.count + step })),
});

describe('createHotStore', () => {
  test('a second evaluation keeps the store and the state it holds', () => {
    const slot = {};
    const first = createHotStore<Counter>(slot)({ count: 0 }, adding(1));
    first.getState().add();

    const second = createHotStore<Counter>(slot)({ count: 0 }, adding(1));

    expect(second).toBe(first);
    expect(second.getState().count).toBe(1);
  });

  test('the edited actions and new fields apply to the kept store', () => {
    const slot = {};
    const store = createHotStore<Counter>(slot)({ count: 0 }, adding(1));
    store.getState().add();

    createHotStore<Counter>(slot)({ count: 0, label: 'new' }, adding(10));
    store.getState().add();

    expect(store.getState().count).toBe(11);
    expect(store.getState().label).toBe('new');
  });

  test('without hot data every call is its own store', () => {
    const first = createHotStore<Counter>(undefined)({ count: 0 }, adding(1));
    const second = createHotStore<Counter>(undefined)({ count: 0 }, adding(1));

    expect(second).not.toBe(first);
  });
});
