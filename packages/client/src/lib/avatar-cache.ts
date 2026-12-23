import { useEffect, useState } from 'react';

import { createClientLogger } from '@/lib/client-logger';

const log = createClientLogger('avatar-cache');

/**
 * How long a cached avatar blob is fresh. Avatars rarely change, so this is
 * long: with a short window every mounted commit row re-fetched its avatar and
 * made a new blob each minute, a burst the grid showed as a blocked frame. A
 * stale blob is still shown while its refresh runs (stale-while-revalidate), so
 * an expiry never blanks an avatar.
 */
const TTL_MS = 30 * 60_000;

/** How long a failed fetch is remembered, so remounting rows do not repeat it. */
const FAILURE_TTL_MS = 5 * 60_000;

/** Soft cap on distinct cached avatars; oldest are evicted (and revoked) past it. */
const MAX_ENTRIES = 300;

interface Entry {
  /** `blob:` object URL of the image, or the remote URL itself when its fetch failed. */
  objectUrl: string;
  /** Epoch ms after which the entry is stale and gets refetched. */
  expiresAt: number;
}

// Module-level so the cache is shared across every mounted component and
// survives row remounts. Keyed by the remote avatar URL.
const cache = new Map<string, Entry>();
// In-flight fetches, so N components asking for the same URL share one request.
const inflight = new Map<string, Promise<string>>();

function getFresh(url: string): string | null {
  const e = cache.get(url);
  if (e && e.expiresAt > Date.now()) return e.objectUrl;
  return null;
}

/** The cached blob for a URL, fresh or stale. */
function getCached(url: string): string | null {
  return cache.get(url)?.objectUrl ?? null;
}

function evictIfNeeded(): void {
  while (cache.size > MAX_ENTRIES) {
    const oldestKey: string | undefined = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const old = cache.get(oldestKey);
    if (old) URL.revokeObjectURL(old.objectUrl);
    cache.delete(oldestKey);
  }
}

/** Keep what we have (a stale blob, else the direct URL) and retry only after a while. */
function rememberFailure(url: string): string {
  const objectUrl = getCached(url) ?? url;
  cache.set(url, { objectUrl, expiresAt: Date.now() + FAILURE_TTL_MS });
  evictIfNeeded();
  return objectUrl;
}

async function load(url: string): Promise<string> {
  try {
    const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!res.ok) {
      log.debug('avatar fetch non-ok', { status: res.status });
      return rememberFailure(url);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    // Replace + revoke any prior (now-expired) entry for this URL.
    const prev = cache.get(url);
    if (prev) URL.revokeObjectURL(prev.objectUrl);
    cache.set(url, { objectUrl, expiresAt: Date.now() + TTL_MS });
    evictIfNeeded();
    return objectUrl;
  } catch (err) {
    // CORS failure / network error.
    log.debug('avatar fetch failed', { error: err instanceof Error ? err.message : String(err) });
    return rememberFailure(url);
  }
}

/**
 * Resolve a remote avatar URL to a locally-cached `blob:` object URL (fresh for
 * {@link TTL_MS}). Within the TTL the image is served from an in-memory blob —
 * zero network — so a virtualized list remounting rows doesn't re-hit GitHub.
 * After it, the stale blob is served while one shared refresh runs. Falls back
 * to the original URL if the fetch can't be cached (e.g. CORS), so the `<img>` /
 * SVG `<image>` still renders either way.
 *
 * Returns `undefined` only while the very first fetch for an uncached URL is in
 * flight (callers show their avatar-less fallback briefly).
 */
function freshOrUndefined(url: string | undefined | null): string | undefined {
  return url ? (getCached(url) ?? undefined) : undefined;
}

export function useCachedAvatar(url: string | undefined | null): string | undefined {
  const [state, setState] = useState(() => ({ url, resolved: freshOrUndefined(url) }));
  // A new URL starts from its cached blob (or nothing while the first fetch is in flight).
  let resolved = state.resolved;
  if (state.url !== url) {
    resolved = freshOrUndefined(url);
    setState({ url, resolved });
  }

  useEffect(() => {
    if (!url) return;
    let active = true;
    // The cache may have filled between this render and its effect (another
    // consumer's fetch for the same URL finished): pick that blob up too.
    const fresh = getFresh(url);
    let promise = fresh ? Promise.resolve(fresh) : inflight.get(url);
    if (!promise) {
      promise = load(url).finally(() => inflight.delete(url));
      inflight.set(url, promise);
    }
    promise.then((next) => {
      if (active) {
        setState((prev) =>
          prev.url === url && prev.resolved === next ? prev : { url, resolved: next },
        );
      }
    });
    return () => {
      active = false;
    };
  }, [url]);

  return resolved;
}
