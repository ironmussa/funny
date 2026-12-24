import { describe, expect, test, vi } from 'bun:test';

import { createLatestFrameFetcher, FrameFetchError } from './latest-frame-fetcher';

function deferredFetch() {
  const calls: Array<{ url: string; resolve: (data: string) => void }> = [];
  const fetch = vi.fn(
    (url: string) => new Promise<string>((resolve) => calls.push({ url, resolve })),
  );
  return { fetch, calls };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createLatestFrameFetcher', () => {
  test('fetches one frame at a time per session and skips the ones in between', async () => {
    const { fetch, calls } = deferredFetch();
    const deliver = vi.fn();
    const frames = createLatestFrameFetcher({ fetch, deliver, onError: vi.fn() });

    for (const n of [1, 2, 3, 4]) frames.push('s1', `/f${n}`);
    expect(calls.map((c) => c.url)).toEqual(['/f1']);

    calls[0].resolve('one');
    await tick();
    // Only the newest waiting frame is fetched next.
    expect(calls.map((c) => c.url)).toEqual(['/f1', '/f4']);
    calls[1].resolve('four');
    await tick();

    expect(deliver.mock.calls).toEqual([
      ['s1', 'one'],
      ['s1', 'four'],
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('sessions do not wait on each other', () => {
    const { calls, fetch } = deferredFetch();
    const frames = createLatestFrameFetcher({ fetch, deliver: vi.fn(), onError: vi.fn() });
    frames.push('s1', '/a');
    frames.push('s2', '/b');
    expect(calls.map((c) => c.url)).toEqual(['/a', '/b']);
  });

  test('a failed fetch is reported and the next frame still loads', async () => {
    const onError = vi.fn();
    const deliver = vi.fn();
    const fetch = vi
      .fn<(url: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error('404'))
      .mockResolvedValueOnce('ok');
    const frames = createLatestFrameFetcher({ fetch, deliver, onError });
    frames.push('s1', '/gone');
    frames.push('s1', '/next');
    await tick();
    await tick();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith('s1', 'ok');
  });
});

describe('a fetcher the server refuses for its rate limit', () => {
  /** A fetcher on a clock moved by its own waits; `answers` are the statuses, in order. */
  function limited(answers: number[]) {
    let clock = 0;
    const waits: number[] = [];
    const fetched: string[] = [];
    const deliver = vi.fn();
    const onError = vi.fn();
    const frames = createLatestFrameFetcher({
      fetch: async (url) => {
        fetched.push(url);
        const status = answers.shift() ?? 200;
        if (status !== 200) throw new FrameFetchError(status);
        return `data:${url}`;
      },
      deliver,
      onError,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
    return { frames, waits, fetched, deliver, onError, advance: (ms: number) => (clock += ms) };
  }

  test('waits longer at each 429 in a row, up to 8 s, then shows the refused frame', async () => {
    const { frames, waits, deliver } = limited([429, 429, 429, 429, 429]);
    frames.push('s1', '/last');
    await tick();
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 8_000]);
    expect(deliver.mock.calls).toEqual([['s1', 'data:/last']]);
  });

  test('a frame that arrived during the wait replaces the refused one', async () => {
    const { frames, fetched } = limited([429]);
    frames.push('s1', '/old');
    frames.push('s1', '/new');
    await tick();
    expect(fetched).toEqual(['/old', '/new']);
  });

  test('a success ends the back-off: the next refusal waits the first step again', async () => {
    const { frames, waits } = limited([429, 429, 200, 429]);
    frames.push('s1', '/a');
    await tick();
    frames.push('s1', '/b');
    await tick();
    expect(waits).toEqual([1_000, 2_000, 1_000]);
  });

  test('any other failure is not retried', async () => {
    const { frames, waits, fetched } = limited([404]);
    frames.push('s1', '/gone');
    await tick();
    expect(waits).toEqual([]);
    expect(fetched).toEqual(['/gone']);
  });

  test('lost frames are reported once per 30 s, with how many were lost', async () => {
    const { frames, onError, advance } = limited([404, 404, 404, 404]);
    for (const url of ['/1', '/2', '/3']) {
      frames.push('s1', url);
      await tick();
    }
    expect(onError.mock.calls.map(([, lost]) => lost)).toEqual([1]);
    advance(30_000);
    frames.push('s1', '/4');
    await tick();
    expect(onError.mock.calls.map(([, lost]) => lost)).toEqual([1, 3]);
  });
});
