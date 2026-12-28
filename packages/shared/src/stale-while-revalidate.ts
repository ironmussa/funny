/**
 * Stale-while-revalidate cache, built on Effect's `Cache`, `FiberMap` and
 * `Semaphore`.
 *
 * A read never waits for a recomputation when a previous value exists: it gets
 * the last known value at once, and a stale one triggers a single background
 * refresh per key. Only a cold key (or one invalidated by a write) waits.
 *
 * - `Cache` shares one lookup between concurrent cold reads of a key, and keeps
 *   the previous value readable while a refresh runs.
 * - `FiberMap` (`onlyIfMissing`) keeps at most one background refresh per key.
 * - `Semaphore` bounds how many keys refresh at once.
 *
 * `refresh` is for a caller that knows the source changed and needs the new
 * value: it waits for a lookup of its own, while the other readers keep getting
 * the last value. After `invalidateWhere` they wait too.
 *
 * Lookups return a neverthrow `Result`; `get` returns one too, so service
 * boundaries keep their `Result` contracts. A failed refresh keeps serving the
 * previous value. Interrupting a refresh (on `invalidate`) stops waiting for
 * it, but cannot cancel work the lookup Promise already started.
 */
import { Cache, Cause, Duration, Effect, Exit, FiberMap, Option, Scope, Semaphore } from 'effect';
import { err, ok, type Result } from 'neverthrow';

export interface StaleWhileRevalidateOptions<A> {
  /** A value younger than this is served without a refresh. */
  freshMs: number;
  /** A value older than this is not served; the read waits for a new one. */
  maxStaleMs: number;
  /** Maximum number of keys kept. */
  capacity: number;
  /** Maximum number of background refreshes running at once. */
  refreshConcurrency: number;
  /** Equality used to decide whether a refresh changed the value. Defaults to JSON equality. */
  isEqual?: (a: A, b: A) => boolean;
  /** Reports a background refresh that failed; the previous value stays in place. */
  onRefreshError?: (key: string, cause: unknown) => void;
  now?: () => number;
}

export interface ReadOptions<A, E> {
  /** Computes a fresh value for the key. The latest caller's lookup is used for refreshes. */
  lookup: () => Promise<Result<A, E>>;
  /** Called after a background refresh produced a value different from the one served. */
  onChanged?: (value: A) => void;
  /**
   * Opaque version of the source (e.g. a write counter). A value cached under a
   * different version is treated as invalidated: the read waits for a new one.
   */
  version?: number;
}

interface Entry<A> {
  value: A;
  at: number;
  version: number | undefined;
  /** Which lookup made it: they are numbered as they start. */
  order: number;
  /** A refresh of it failed: the next read tries again, however recent it is. */
  outdated?: boolean;
}

class LookupFailure<E> {
  constructor(readonly error: E) {}
}

const jsonEqual = <A>(a: A, b: A) => JSON.stringify(a) === JSON.stringify(b);

export function createStaleWhileRevalidate<A, E = unknown>(
  options: StaleWhileRevalidateOptions<A>,
) {
  const now = options.now ?? (() => Date.now());
  const isEqual = options.isEqual ?? jsonEqual;
  const latest = new Map<string, ReadOptions<A, E>>();
  /** The last value of a key while `refresh` computes a new one; only then is it here. */
  const refreshing = new Map<string, Entry<A>>();
  let lookups = 0;
  const scope = Scope.makeUnsafe();
  const permits = Semaphore.makeUnsafe(options.refreshConcurrency);
  const refreshes = Effect.runSync(Scope.provide(FiberMap.make<string>(), scope));

  const cache: Cache.Cache<string, Entry<A>, LookupFailure<E>> = Effect.runSync(
    Cache.makeWith(
      (key: string) =>
        Effect.gen(function* () {
          const read = latest.get(key);
          if (!read) return yield* Effect.die(new Error(`No lookup registered for ${key}`));
          const order = ++lookups;
          const result = yield* Effect.promise(() => read.lookup());
          if (result.isOk()) {
            const entry = { value: result.value, at: now(), version: read.version, order };
            // A later `refresh` took this lookup's place in the cache: until that
            // one ends, this is the last value known.
            const last = refreshing.get(key);
            if (last && last.order < order) refreshing.set(key, entry);
            return entry;
          }
          // A refresh that fails keeps the value it was refreshing: `Cache.refresh`
          // leaves the previous entry readable until the new lookup settles.
          const previous = yield* Cache.getSuccess(cache, key);
          if (Option.isSome(previous)) {
            options.onRefreshError?.(key, result.error);
            return previous.value;
          }
          return yield* Effect.fail(new LookupFailure(result.error));
        }),
      {
        capacity: options.capacity,
        // Failures are never cached; successes live until evicted or invalidated.
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      },
    ),
  );

  const refreshInBackground = (key: string, served: Entry<A>) =>
    FiberMap.run(
      refreshes,
      key,
      permits
        .withPermits(1)(
          Effect.gen(function* () {
            const next = yield* Cache.refresh(cache, key);
            if (next !== served && !isEqual(next.value, served.value)) {
              latest.get(key)?.onChanged?.(next.value);
            }
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              if (!Cause.hasInterruptsOnly(cause))
                options.onRefreshError?.(key, Cause.squash(cause));
            }),
          ),
        ),
      { onlyIfMissing: true },
    );

  /** The value of a lookup started for this read, or one it may share. */
  const awaitLookup = (key: string): Effect.Effect<A, LookupFailure<E>> =>
    Effect.gen(function* () {
      while (true) {
        const entry = yield* Cache.get(cache, key);
        const current = latest.get(key);
        // Invalidated while this read waited, and nobody asked again: the value
        // is for whoever asked before.
        if (!current) return entry.value;
        // This read may have joined a lookup that started before the source
        // changed: that value is for whoever asked before.
        if (entry.version === current.version) return entry.value;
        // The first of several such reads drops it; the others join its lookup.
        const kept = yield* Cache.getSuccess(cache, key);
        if (Option.isSome(kept) && kept.value === entry) yield* invalidateEffect(key);
      }
    });

  const read = (key: string): Effect.Effect<A, LookupFailure<E>> =>
    Effect.gen(function* () {
      const version = latest.get(key)?.version;
      const cached = Option.getOrUndefined(yield* Cache.getSuccess(cache, key));
      const entry = cached ?? refreshing.get(key);
      if (entry) {
        const age = now() - entry.at;
        if (entry.version === version && age <= options.maxStaleMs) {
          if (cached && (cached.outdated || age > options.freshMs))
            yield* refreshInBackground(key, cached);
          return entry.value;
        }
        // Too old, or computed before a write: never serve it. A `refresh` under
        // way keeps its lookup, which this read joins.
        refreshing.delete(key);
        if (cached) yield* invalidateEffect(key);
      }
      return yield* awaitLookup(key);
    });

  const recompute = (key: string): Effect.Effect<A, LookupFailure<E>> =>
    Effect.gen(function* () {
      const cached = yield* Cache.getSuccess(cache, key);
      if (Option.isSome(cached)) refreshing.set(key, cached.value);
      yield* invalidateEffect(key);
      const exit = yield* Effect.exit(awaitLookup(key));
      const settled = Option.isSome(yield* Cache.getSuccess(cache, key));
      // A later refresh still computing keeps the last value for its own end.
      if (settled || !(yield* Cache.has(cache, key))) {
        const last = refreshing.get(key);
        refreshing.delete(key);
        if (last && !settled) yield* Cache.set(cache, key, { ...last, outdated: true });
      }
      return yield* exit;
    });

  const invalidateEffect = (key: string) =>
    Effect.andThen(FiberMap.remove(refreshes, key), Cache.invalidate(cache, key));

  /**
   * Drop the registered lookups of keys the cache evicted (by capacity), so
   * `latest` stays bounded by the cache. Runs only once it outgrows the
   * capacity; a key with a lookup or refresh in flight is in the cache or the
   * refresh map, so it is kept.
   */
  const pruneLatest = () => {
    if (latest.size <= options.capacity) return;
    for (const key of latest.keys()) {
      if (Effect.runSync(Cache.has(cache, key))) continue;
      if (Effect.runSync(FiberMap.has(refreshes, key))) continue;
      latest.delete(key);
    }
  };

  const run = async (
    key: string,
    readOptions: ReadOptions<A, E>,
    effect: Effect.Effect<A, LookupFailure<E>>,
  ): Promise<Result<A, E>> => {
    latest.set(key, readOptions);
    const exit = await Effect.runPromiseExit(effect);
    pruneLatest();
    if (Exit.isSuccess(exit)) return ok(exit.value);
    const failure = Cause.squash(exit.cause);
    if (failure instanceof LookupFailure) {
      // SAFETY: LookupFailure is private to this module and only created from the
      // lookup's own Err(E) above, so its `error` is an E.
      return err(failure.error as E);
    }
    throw failure;
  };

  return {
    /** The cached value for `key`: fresh, stale (refreshing in the background), or newly computed. */
    get(key: string, readOptions: ReadOptions<A, E>): Promise<Result<A, E>> {
      return run(key, readOptions, read(key));
    },

    /**
     * A value computed by a lookup started now, never one kept or under way.
     * Until it ends, `get` answers with the last value when it may still be
     * served, and starts no lookup. A failure is returned, and leaves the last
     * value in place. `onChanged` is not called.
     */
    refresh(key: string, readOptions: Omit<ReadOptions<A, E>, 'onChanged'>): Promise<Result<A, E>> {
      return run(key, readOptions, recompute(key));
    },

    /** Drop the value (and any refresh in flight) for every key matching `predicate`. */
    invalidateWhere(predicate: (key: string) => boolean): void {
      for (const key of refreshing.keys()) {
        if (predicate(key)) refreshing.delete(key);
      }
      const keys = Effect.runSync(Cache.keys(cache));
      for (const key of keys) {
        if (predicate(key)) Effect.runSync(invalidateEffect(key));
      }
      for (const key of latest.keys()) {
        if (predicate(key)) latest.delete(key);
      }
    },

    /** Drop every value and interrupt every refresh. */
    clear(): void {
      Effect.runSync(Effect.andThen(FiberMap.clear(refreshes), Cache.invalidateAll(cache)));
      latest.clear();
      refreshing.clear();
    },

    has(key: string): boolean {
      return Effect.runSync(Cache.has(cache, key));
    },

    /** Number of keys with a registered lookup (for tests and diagnostics). */
    trackedKeyCount(): number {
      return latest.size;
    },
  };
}

export type StaleWhileRevalidate<A, E = unknown> = ReturnType<
  typeof createStaleWhileRevalidate<A, E>
>;
