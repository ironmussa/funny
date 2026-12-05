import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';

import type { RenderItem } from '@/lib/render-items';

interface BatchCall {
  texts: string[];
  signal: AbortSignal | undefined;
}

const batchCalls: BatchCall[] = [];
/** How many texts of its batch each `prepareBatch` call reports as prepared. */
let preparedPerBatch: (texts: string[]) => number | Promise<number> = (texts) => texts.length;

// The cache always misses: the state a list is in once another list has pushed
// its texts out of the shared, bounded prepare cache.
mock.module('@/hooks/use-pretext', () => ({
  getCachedPrepared: () => undefined,
  isPretextReady: () => false,
  layoutSync: () => ({ height: 0 }),
  prepareBatch: async (texts: string[], _font: string, options?: { signal?: AbortSignal }) => {
    batchCalls.push({ texts, signal: options?.signal });
    return preparedPerBatch(texts);
  },
  makeProseFont: () => '14px sans-serif',
  makeMonoFont: () => '14px monospace',
  preloadPretext: () => {},
  ensurePretextLoaded: () => Promise.resolve({}),
}));

// Imported after the mock, which bun does not hoist.
const { usePretextWarmup } = await import('@/components/thread/MemoizedMessageList.hooks');

const FONTS = { proseFont: '14px sans-serif', proseLineHeight: 20, codeLineHeight: 18 };

function message(id: string, content: string): RenderItem {
  return { type: 'message', msg: { id, role: 'assistant', content } };
}

function renderWarmup(items: RenderItem[], enabled = true) {
  return renderHook(
    (props: { items: RenderItem[] }) => usePretextWarmup(props.items, FONTS, undefined, enabled),
    { initialProps: { items } },
  );
}

async function batchCount(count: number) {
  await waitFor(() => expect(batchCalls.length).toBe(count));
}

/** Long enough for a scheduled pass to have run. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe('usePretextWarmup', () => {
  beforeEach(() => {
    batchCalls.length = 0;
    preparedPerBatch = (texts) => texts.length;
  });

  test('prepares each message once, though the shared cache no longer holds it', async () => {
    const first = [message('m1', 'one'), message('m2', 'two')];
    const { rerender } = renderWarmup(first);
    await batchCount(1);
    expect(batchCalls[0].texts).toEqual(['one', 'two']);

    // A streamed event rebuilds the items; only the new message is prepared.
    rerender({ items: [...first, message('m3', 'three')] });
    await batchCount(2);
    expect(batchCalls[1].texts).toEqual(['three']);

    rerender({ items: [...first, message('m3', 'three')] });
    await settle();
    expect(batchCalls.length).toBe(2);
  });

  test('prepares a message again when its content changed', async () => {
    const { rerender } = renderWarmup([message('m1', 'par')]);
    await batchCount(1);

    rerender({ items: [message('m1', 'partial')] });
    await batchCount(2);
    expect(batchCalls[1].texts).toEqual(['partial']);
  });

  test('aborts the running batch when a newer pass replaces it', async () => {
    preparedPerBatch = () => new Promise<number>(() => {});
    const { rerender, unmount } = renderWarmup([message('m1', 'one')]);
    await batchCount(1);
    expect(batchCalls[0].signal?.aborted).toBe(false);

    rerender({ items: [message('m1', 'one'), message('m2', 'two')] });
    expect(batchCalls[0].signal?.aborted).toBe(true);

    await batchCount(2);
    unmount();
    expect(batchCalls[1].signal?.aborted).toBe(true);
  });

  test('leaves the texts an aborted batch did not reach to the next pass', async () => {
    preparedPerBatch = () => 1;
    const first = [message('m1', 'one'), message('m2', 'two')];
    const { rerender } = renderWarmup(first);
    await batchCount(1);
    await settle();

    rerender({ items: [...first] });
    await batchCount(2);
    expect(batchCalls[1].texts).toEqual(['two']);
  });

  test('prepares nothing for a list that does not use the estimates', async () => {
    renderWarmup([message('m1', 'one')], false);
    await settle();
    expect(batchCalls.length).toBe(0);
  });
});
