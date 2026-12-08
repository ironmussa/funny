import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { okAsync } from 'neverthrow';

const generate = vi.fn();
mock.module('@/data/thread-recap/api', () => ({
  threadRecapApi: { generate },
  UTILITY_MODEL_UNAVAILABLE: 'utility-model-unavailable',
}));

const { finishedProgressKey, MAX_FINISHED_PROGRESS_FILES, rememberFinishedProgress } =
  await import('@/data/progress/queries');
const { readFinishedProgress } = await import('@/data/progress/read');
const { threadRecapQuery } = await import('@/data/thread-recap/queries');
const { installTestDataLayer, resetTestDataLayer } = await import('../helpers/data-layer-harness');

beforeEach(() => generate.mockReset());
afterEach(() => resetTestDataLayer());

// Regression: finished progress files and every recap version were kept with
// gcTime Infinity, so a long session kept them all.
describe('session query bounds', () => {
  test('keeps the most recently used finished progress files only', () => {
    const layer = installTestDataLayer();
    for (let i = 0; i < MAX_FINISHED_PROGRESS_FILES; i++) {
      rememberFinishedProgress(`/p/${i}`, `content ${i}`, layer);
    }
    // Reading the oldest makes it the most recently used.
    expect(readFinishedProgress('/p/0', layer)).toBe('content 0');
    rememberFinishedProgress('/p/new', 'new', layer);

    const has = (path: string) =>
      layer.queryClient.getQueryData(finishedProgressKey(path)) !== undefined;
    expect(has('/p/0')).toBe(true);
    expect(has('/p/1')).toBe(false);
    expect(has('/p/new')).toBe(true);
  });

  test("a thread's recap for a newer message drops its older recaps", async () => {
    const layer = installTestDataLayer();
    generate.mockReturnValue(okAsync({ recap: 'summary' }));
    const body = (newestMessageId: string) => ({ newestMessageId }) as never;

    await layer.queryClient.fetchQuery(threadRecapQuery('t1', body('m1'), '', layer));
    await layer.queryClient.fetchQuery(threadRecapQuery('t2', body('x1'), '', layer));
    await layer.queryClient.fetchQuery(threadRecapQuery('t1', body('m2'), '', layer));

    const cache = layer.queryClient.getQueryCache();
    expect(cache.find({ queryKey: ['thread-recap', 't1', 'm1'], exact: true })).toBeUndefined();
    expect(cache.find({ queryKey: ['thread-recap', 't1', 'm2'], exact: true })).toBeDefined();
    // Another thread's recap is not touched.
    expect(cache.find({ queryKey: ['thread-recap', 't2', 'x1'], exact: true })).toBeDefined();
  });
});
