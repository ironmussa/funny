import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

let load = 0;

/** A fresh copy of the store, as after a page reload. */
async function reload() {
  load += 1;
  const module: typeof import('@/stores/thread-groups-store') = await import(
    `@/stores/thread-groups-store?reload=${load}`
  );
  return module.useThreadGroupsStore;
}

describe('thread groups store', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  test('only Recently done starts collapsed', async () => {
    expect((await reload()).getState().collapsed).toEqual({ 'recent-done': true });
  });

  test('what the user collapsed or opened survives a reload', async () => {
    const store = await reload();
    store.getState().setCollapsed('recent-done', false);
    store.getState().setCollapsed('activity', true);
    store.getState().setCollapsed('project:p1', true);
    expect((await reload()).getState().collapsed).toEqual({
      activity: true,
      'project:p1': true,
      'recent-done': false,
    });
  });
});
