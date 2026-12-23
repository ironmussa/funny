import { afterEach, beforeEach, describe, expect, setSystemTime, test, vi } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';

import { useCachedAvatar } from '@/lib/avatar-cache';

const realCreateObjectURL = URL.createObjectURL;
const realRevokeObjectURL = URL.revokeObjectURL;

describe('useCachedAvatar', () => {
  let resolvers: Map<string, (res: Response) => void>;

  beforeEach(() => {
    resolvers = new Map();
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (input) => new Promise<Response>((resolve) => resolvers.set(String(input), resolve)),
    );
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:avatar-${++n}`);
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setSystemTime();
    URL.createObjectURL = realCreateObjectURL;
    URL.revokeObjectURL = realRevokeObjectURL;
  });

  test('resolves a URL to its blob, starts a new URL empty, and serves a cached URL at once', async () => {
    const a = `https://example.test/a-${Math.random()}.png`;
    const b = `https://example.test/b-${Math.random()}.png`;
    const { result, rerender } = renderHook(({ url }) => useCachedAvatar(url), {
      initialProps: { url: a },
    });
    expect(result.current).toBeUndefined();
    resolvers.get(a)?.(new Response('a'));
    await waitFor(() => expect(result.current).toBe('blob:avatar-1'));

    // A new URL does not keep showing the previous avatar while it loads.
    rerender({ url: b });
    expect(result.current).toBeUndefined();
    resolvers.get(b)?.(new Response('b'));
    await waitFor(() => expect(result.current).toBe('blob:avatar-2'));

    // Back to a cached URL: served from the cache in the same render, no new fetch.
    rerender({ url: a });
    expect(result.current).toBe('blob:avatar-1');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  test('serves a stale blob at once and refreshes it in the background', async () => {
    const d = `https://example.test/d-${Math.random()}.png`;
    const first = renderHook(() => useCachedAvatar(d));
    resolvers.get(d)?.(new Response('d'));
    await waitFor(() => expect(first.result.current).toBe('blob:avatar-1'));
    first.unmount();

    // Still fresh after a few minutes: a remount makes no request.
    setSystemTime(new Date(Date.now() + 5 * 60_000));
    const fresh = renderHook(() => useCachedAvatar(d));
    expect(fresh.result.current).toBe('blob:avatar-1');
    fresh.unmount();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    // Past the TTL: the stale blob shows in the first render, one refresh replaces it.
    setSystemTime(new Date(Date.now() + 60 * 60_000));
    const stale = renderHook(() => useCachedAvatar(d));
    expect(stale.result.current).toBe('blob:avatar-1');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    resolvers.get(d)?.(new Response('d2'));
    await waitFor(() => expect(stale.result.current).toBe('blob:avatar-2'));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:avatar-1');
  });

  test('keeps the stale blob when its refresh fails', async () => {
    const e = `https://example.test/e-${Math.random()}.png`;
    const first = renderHook(() => useCachedAvatar(e));
    resolvers.get(e)?.(new Response('e'));
    await waitFor(() => expect(first.result.current).toBe('blob:avatar-1'));
    first.unmount();

    setSystemTime(new Date(Date.now() + 60 * 60_000));
    const stale = renderHook(() => useCachedAvatar(e));
    resolvers.get(e)?.(new Response('', { status: 429 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(stale.result.current).toBe('blob:avatar-1');
  });

  test('falls back to the direct URL when the fetch fails', async () => {
    const c = `https://example.test/c-${Math.random()}.png`;
    const { result } = renderHook(() => useCachedAvatar(c));
    resolvers.get(c)?.(new Response('', { status: 404 }));
    await waitFor(() => expect(result.current).toBe(c));
  });

  test('does not repeat a failed fetch on every remount, and retries later', async () => {
    const f = `https://example.test/f-${Math.random()}.png`;
    const first = renderHook(() => useCachedAvatar(f));
    resolvers.get(f)?.(new Response('', { status: 404 }));
    await waitFor(() => expect(first.result.current).toBe(f));
    first.unmount();

    const second = renderHook(() => useCachedAvatar(f));
    expect(second.result.current).toBe(f);
    second.unmount();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    setSystemTime(new Date(Date.now() + 10 * 60_000));
    const later = renderHook(() => useCachedAvatar(f));
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    resolvers.get(f)?.(new Response('f'));
    await waitFor(() => expect(later.result.current).toBe('blob:avatar-1'));
  });

  test('returns undefined without a URL', () => {
    const { result } = renderHook(() => useCachedAvatar(null));
    expect(result.current).toBeUndefined();
  });
});
