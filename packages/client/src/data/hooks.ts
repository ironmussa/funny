import {
  hashKey,
  QueriesObserver,
  QueryObserver,
  type QueryClient,
  type QueryFunction,
  type QueryKey,
  type QueryObserverResult,
} from '@tanstack/query-core';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import type { DataLayer } from './data-layer';
import type { QueryStatusView } from './query-client';
import { getDataLayer, subscribeDataLayer } from './runtime';

/** The current session's data layer. Re-renders when the session swaps it. */
export function useDataLayer(): DataLayer {
  return useSyncExternalStore(subscribeDataLayer, getDataLayer, getDataLayer);
}

export interface DataQueryOptions<T> {
  queryKey: QueryKey;
  queryFn: QueryFunction<T>;
  /** A function decides from the query's state, e.g. ask sooner after an empty answer. */
  staleTime?: number | ((query: QueryStatusView) => number);
  enabled?: boolean;
  /**
   * Refetch while a component reads it (data a server job changes without an
   * event). A function decides from the query's state, e.g. poll only while
   * the last fetch failed.
   */
  refetchInterval?: number | ((query: QueryStatusView) => number | false | undefined);
}

/**
 * One observer per query client, key and behavior options, shared by every
 * component reading that key the same way. Readers of one key with different
 * options (a cache-only `enabled: false` reader next to a fetching one) get
 * separate observers on the same cached query: a shared observer would have
 * each reader's `setOptions` undo the other's on every render, a loop React
 * stops with "Maximum update depth exceeded".
 */
const observers = new WeakMap<QueryClient, Map<string, QueryObserver<unknown>>>();

function observerHash<T>(options: DataQueryOptions<T>): string {
  const named = <V>(option: V) => (option instanceof Function ? 'fn' : (option ?? null));
  return hashKey([
    options.queryKey,
    options.enabled ?? true,
    named(options.staleTime),
    named(options.refetchInterval),
  ]);
}

/** The per-client map of shared observers, created on first use. */
function observerMap<O>(maps: WeakMap<QueryClient, Map<string, O>>, client: QueryClient) {
  let byKey = maps.get(client);
  if (!byKey) {
    byKey = new Map();
    maps.set(client, byKey);
  }
  return byKey;
}

interface SharedObserver {
  subscribe(listener: () => void): () => void;
  hasListeners(): boolean;
}

/**
 * Subscribe a reader to a shared observer, keeping the map entry only while
 * the observer has readers.
 *
 * An observer holds its query and last result. Left in the map after its last
 * reader unmounted (query-core then destroys it, detaching it from the query),
 * it would keep that query's data alive until the session ends, past the
 * client's `gcTime`. A render that never commits creates an observer that is
 * never inserted; the first reader to subscribe inserts its observer, and
 * later renders share it. StrictMode's unsubscribe / subscribe pair removes
 * and re-inserts the same observer within one commit.
 */
function subscribeShared<O extends SharedObserver>(
  byKey: Map<string, O>,
  keyHash: string,
  observer: O,
  onChange: () => void,
): () => void {
  if (!byKey.has(keyHash)) byKey.set(keyHash, observer);
  const unsubscribe = observer.subscribe(onChange);
  return () => {
    unsubscribe();
    if (!observer.hasListeners() && byKey.get(keyHash) === observer) byKey.delete(keyHash);
  };
}

/**
 * The observer this reader would insert when it subscribes, kept across its
 * renders (for the same client and key) so the subscription does not change
 * on every render before the first commit.
 */
function usePendingObserver<O>(client: QueryClient, keyHash: string, create: () => O): O {
  const [pending, setPending] = useState(() => ({ client, keyHash, observer: create() }));
  if (pending.client === client && pending.keyHash === keyHash) return pending.observer;
  // The key changed: adjust the state during render (React re-renders at once).
  const next = { client, keyHash, observer: create() };
  setPending(next);
  return next.observer;
}

/** The shared observer of a query and how a component subscribes to it. */
function useSharedQueryObserver<T>(options: DataQueryOptions<T>) {
  const client = useDataLayer().queryClient;
  const byKey = observerMap(observers, client);
  const keyHash = observerHash(options);
  const pending = usePendingObserver(client, keyHash, () => new QueryObserver(client, options));
  // SAFETY: a query key is read with one data type T everywhere (the key names
  // one request), and the observer under this hash was built from that key's options.
  const observer = (byKey.get(keyHash) as QueryObserver<T> | undefined) ?? pending;
  useEffect(() => {
    observer.setOptions(options);
  });
  const subscribe = useCallback(
    // SAFETY: the map only hands the observer back through the cast above,
    // for the same key and so the same T.
    (onChange: () => void) =>
      subscribeShared(byKey, keyHash, observer as QueryObserver<unknown>, onChange),
    [byKey, keyHash, observer],
  );
  return { observer, subscribe };
}

/**
 * Subscribe to a query on the session's `QueryClient`, for request-shaped data
 * that is not an entity collection (aggregates, stats). Fetches on first
 * subscribe when stale; every component using the same key shares the result.
 */
export function useDataQuery<T>(options: DataQueryOptions<T>): QueryObserverResult<T> {
  const { observer, subscribe } = useSharedQueryObserver(options);
  const current = useCallback(() => observer.getCurrentResult(), [observer]);
  return useSyncExternalStore(subscribe, current, current);
}

/**
 * One part of what a query last answered, without asking for it: for the many
 * small readers (a chip per row) of a query something else keeps fresh. A
 * reader renders again only when its part changes, not on every fetch.
 * `select` must return a value of the data itself, or a primitive.
 */
export function useCachedQueryPart<T, S>(
  options: Pick<DataQueryOptions<T>, 'queryKey' | 'queryFn'>,
  select: (data: T) => S | undefined,
): S | undefined {
  const { queryKey, queryFn } = options;
  const { observer, subscribe } = useSharedQueryObserver({ queryKey, queryFn, enabled: false });
  const current = () => {
    const { data } = observer.getCurrentResult();
    return data === undefined ? undefined : select(data);
  };
  return useSyncExternalStore(subscribe, current, current);
}

const queriesObservers = new WeakMap<QueryClient, Map<string, QueriesObserver>>();

/** How many shared observers a client keeps (`useDataQuery` + `useDataQueries`; tests). */
export function sharedObserverCountForTest(client: QueryClient): number {
  return (observers.get(client)?.size ?? 0) + (queriesObservers.get(client)?.size ?? 0);
}

/**
 * `useDataQuery` for a fixed list of keys (one query per item), so each key
 * keeps its own freshness and a slow request does not hold up the others.
 */
export function useDataQueries<T>(
  queries: readonly DataQueryOptions<T>[],
): readonly QueryObserverResult<T>[] {
  const client = useDataLayer().queryClient;
  const byKey = observerMap(queriesObservers, client);
  const keyHash = hashKey(queries.map((q) => q.queryKey));
  const pending = usePendingObserver(
    client,
    keyHash,
    () => new QueriesObserver(client, [...queries]),
  );
  const shared = byKey.get(keyHash) ?? pending;
  useEffect(() => {
    shared.setQueries([...queries]);
  });
  const subscribe = useCallback(
    (onChange: () => void) => subscribeShared(byKey, keyHash, shared, onChange),
    [byKey, keyHash, shared],
  );
  const current = useCallback(() => shared.getCurrentResult(), [shared]);
  // SAFETY: the observer for this key list was set with `queries`, all
  // DataQueryOptions<T>, so each result's data is a T.
  return useSyncExternalStore(subscribe, current, current) as QueryObserverResult<T>[];
}
