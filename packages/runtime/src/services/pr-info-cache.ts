/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Per-branch PR info cache shared by the git routes and the `git:changed`
 * status path. `gh pr list` is a GitHub API call (~320ms, rate limited) that
 * runs on the shared process pool; without this cache the status refresh
 * after every file-changing tool call issued one. `null` is a valid cached
 * value meaning "no PR exists for this branch".
 */

import { lookupPRForBranch, type BranchPRInfo } from '@funny/core/git';

import { log } from '../lib/logger.js';
import { startSpan } from '../lib/telemetry.js';

const PR_INFO_CACHE_TTL_MS = 60_000; // 1 minute
// How long an expired answer may still be shown while a fresh lookup runs, so a
// PR badge does not blink out every minute when its entry expires.
const PR_INFO_STALE_MAX_MS = 10 * 60_000;
// A merged or closed PR rarely changes, and a PR funny creates for the branch
// invalidates the entry, so a terminal answer stays fresh as long as it is kept.
const PR_INFO_TERMINAL_TTL_MS = PR_INFO_STALE_MAX_MS;
// After a failed lookup (timeout on a busy runner, rate limit) the branch is not
// looked up again for this long: retrying at once only adds load to the process
// pool that made it time out. Callers get the last known answer meanwhile.
const PR_FAILURE_BACKOFF_MS = 30_000;

const prInfoCache = new Map<string, { data: BranchPRInfo | null; ts: number }>();
const prFetchInflight = new Map<string, Promise<BranchPRInfo | null>>();
// Lookups detached by invalidatePRInfo: one that started before an
// invalidation must not write its (possibly stale) answer back afterwards.
// A lookup leaves the set when it settles, so nothing is kept per branch.
const detachedLookups = new Set<Promise<BranchPRInfo | null>>();
// When the last lookup of a branch failed, until a lookup succeeds.
const failedAt = new Map<string, number>();

function prCacheKey(projectPath: string, branch: string): string {
  return `${projectPath}::${branch}`;
}

/** Read cached PR info. Returns `undefined` on miss, `null` for known-no-PR, otherwise the cached value. */
export function getCachedPR(projectPath: string, branch: string): BranchPRInfo | null | undefined {
  const cached = cachedEntry(projectPath, branch);
  if (!cached || Date.now() - cached.ts >= freshFor(cached.data)) return undefined;
  return cached.data;
}

function freshFor(data: BranchPRInfo | null): number {
  return data && data.prState !== 'OPEN' ? PR_INFO_TERMINAL_TTL_MS : PR_INFO_CACHE_TTL_MS;
}

/** Whether the branch's last lookup failed recently enough not to retry yet. */
function inFailureBackoff(key: string): boolean {
  const at = failedAt.get(key);
  if (at === undefined) return false;
  if (Date.now() - at < PR_FAILURE_BACKOFF_MS) return true;
  failedAt.delete(key);
  return false;
}

/**
 * The last answer for a branch even when it has expired (up to
 * {@link PR_INFO_STALE_MAX_MS}), to show while a fresh lookup revalidates it.
 * Same `undefined` / `null` meaning as {@link getCachedPR}.
 */
export function getLastKnownPR(
  projectPath: string,
  branch: string,
): BranchPRInfo | null | undefined {
  return cachedEntry(projectPath, branch)?.data;
}

function cachedEntry(projectPath: string, branch: string) {
  const key = prCacheKey(projectPath, branch);
  const cached = prInfoCache.get(key);
  if (cached && Date.now() - cached.ts >= PR_INFO_STALE_MAX_MS) {
    prInfoCache.delete(key);
    return undefined;
  }
  return cached;
}

/** Cache an answer, dropping answers too old to be shown at all. */
function storePR(key: string, data: BranchPRInfo | null): void {
  const now = Date.now();
  for (const [other, entry] of prInfoCache) {
    if (now - entry.ts >= PR_INFO_STALE_MAX_MS) prInfoCache.delete(other);
  }
  for (const [other, at] of failedAt) {
    if (now - at >= PR_FAILURE_BACKOFF_MS) failedAt.delete(other);
  }
  prInfoCache.set(key, { data, ts: now });
}

/** Number of cached answers (for tests and diagnostics). */
export function prInfoCacheSize(): number {
  return prInfoCache.size;
}

/** Start (or join) the lookup for a branch; the result is cached on success. */
function fetchPR(
  projectPath: string,
  branch: string,
  ghEnv: Record<string, string> | undefined,
  background: boolean,
): Promise<BranchPRInfo | null> {
  const key = prCacheKey(projectPath, branch);
  const inflight = prFetchInflight.get(key);
  if (inflight) return inflight;
  const span = startSpan('github.pr_lookup', { attributes: { branch, background } });
  // A failed lookup (gh error, rate limit, timeout) rejects instead of reading
  // as "no PR", so it is never cached and the next call retries.
  // Assigned before the body's first await resumes, so the check below sees it.
  let promise!: Promise<BranchPRInfo | null>;
  promise = (async () => {
    const result = await lookupPRForBranch(projectPath, branch, ghEnv);
    if (result.isErr()) {
      span.end('error', result.error.message);
      // Logged here, once per lookup, not by each caller that joined it.
      log.warn('PR lookup failed', {
        namespace: 'git-service',
        branch,
        background,
        error: result.error.message,
      });
      if (!detachedLookups.has(promise)) failedAt.set(key, Date.now());
      throw new Error(result.error.message);
    }
    span.end('ok');
    if (!detachedLookups.has(promise)) {
      failedAt.delete(key);
      storePR(key, result.value);
    }
    return result.value;
  })();
  prFetchInflight.set(key, promise);
  const clear = () => {
    detachedLookups.delete(promise);
    if (prFetchInflight.get(key) === promise) prFetchInflight.delete(key);
  };
  promise.then(clear, clear);
  return promise;
}

/**
 * PR info for a branch: the cached value when fresh, otherwise one lookup
 * shared by every concurrent caller. A failed lookup is not cached: it
 * resolves to the last known answer (or `null`), and the branch is retried
 * once {@link PR_FAILURE_BACKOFF_MS} has passed.
 */
export async function getPRInfoCached(
  projectPath: string,
  branch: string,
  ghEnv?: Record<string, string>,
): Promise<BranchPRInfo | null> {
  const cached = getCachedPR(projectPath, branch);
  if (cached !== undefined) return cached;
  const lastKnown = () => getLastKnownPR(projectPath, branch) ?? null;
  if (inFailureBackoff(prCacheKey(projectPath, branch))) return lastKnown();
  try {
    return await fetchPR(projectPath, branch, ghEnv, false);
  } catch {
    return lastKnown(); // logged once by fetchPR
  }
}

/**
 * Fire-and-forget PR lookup. Caches the result and invokes `onUpdate` so the
 * caller can broadcast a follow-up WS event with the freshly-resolved PR info.
 * Deduped per (projectPath, branch) so concurrent thread switches don't pile
 * up `gh pr list` invocations: a caller that arrives while a lookup is in
 * flight joins it, and its `onUpdate` still runs when it lands.
 */
export function schedulePRLookup(opts: {
  projectPath: string;
  branch: string;
  ghEnv?: Record<string, string>;
  onUpdate?: (pr: BranchPRInfo | null) => void;
}): void {
  const { projectPath, branch, ghEnv, onUpdate } = opts;
  const cached = getCachedPR(projectPath, branch);
  if (cached !== undefined) {
    onUpdate?.(cached);
    return;
  }
  if (inFailureBackoff(prCacheKey(projectPath, branch))) return;
  fetchPR(projectPath, branch, ghEnv, true).then(
    (pr) => onUpdate?.(pr),
    () => {}, // logged once by fetchPR
  );
}

/**
 * Drop cached PR info for a branch in every project, e.g. right after a PR
 * was created for it, so the next status refresh shows it without waiting
 * for the TTL.
 */
export function invalidatePRInfo(branch: string): void {
  const suffix = `::${branch}`;
  const keys = new Set([...prInfoCache.keys(), ...prFetchInflight.keys()]);
  for (const key of keys) {
    if (!key.endsWith(suffix)) continue;
    prInfoCache.delete(key);
    failedAt.delete(key);
    // Detach a lookup already in flight: callers start a fresh one, and its
    // completion can no longer overwrite the cache.
    const inflight = prFetchInflight.get(key);
    if (inflight) detachedLookups.add(inflight);
    prFetchInflight.delete(key);
  }
}

/** Test-only: clear all cached and in-flight PR lookups. */
export function resetPRInfoCacheForTests(): void {
  prInfoCache.clear();
  prFetchInflight.clear();
  detachedLookups.clear();
  failedAt.clear();
}
