/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Per-branch PR info cache shared by the git routes and the `git:changed`
 * status path. A PR lookup is a GitHub API call (rate limited); without this
 * cache the status refresh after every file-changing tool call issued one.
 * `null` is a valid cached value meaning "no PR exists for this branch". Where
 * a lookup is asked (the GitHub gateway, or `gh` for a repository it cannot
 * ask about) is `pr-lookup-source.ts`'s decision.
 *
 * `prInfoCache` holds what this process was answered, and only that can be
 * fresh. The answers are also kept across restarts (`pr-info-store.ts`): one
 * from there is a last known answer, looked up again before anything is decided
 * from it, since the branch's name may have been used again meanwhile.
 */

import type { BranchPRInfo, RepoPRListing } from '@funny/core/git';
import type { DomainError } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import { startSpan } from '../lib/telemetry.js';
import { prInfoStore, PRInfoStore, setPRInfoStore, type StoredPRAnswer } from './pr-info-store.js';
import { listRepoPRs, lookupPRForBranch, lookupPRsForBranches } from './pr-lookup-source.js';

const PR_INFO_CACHE_TTL_MS = 5 * 60_000; // 5 minutes
// How long an expired answer may still be shown while a fresh lookup runs, so a
// PR badge does not blink out when its entry expires.
const PR_INFO_STALE_MAX_MS = 30 * 60_000;
// A list (the threads of a project, the branches of a graph) shows many
// branches nobody works on. Each time such a branch still has no PR, a list
// waits twice as long before it asks again, up to this.
const LISTED_NO_PR_MAX_MS = 20 * 60_000;
// Default branches are merge targets, never PR head branches; looking them up
// wastes hundreds of `gh pr list --head master` calls per day.
const DEFAULT_BRANCHES = new Set(['main', 'master']);

function isDefaultBranch(branch: string): boolean {
  return DEFAULT_BRANCHES.has(branch);
}
// A closed PR rarely changes, and a PR funny creates for the branch invalidates
// the entry, so a closed answer stays fresh as long as it is kept.
const PR_INFO_TERMINAL_TTL_MS = PR_INFO_STALE_MAX_MS;
// A merged PR never changes, so its answer is kept (and fresh) for the whole
// runner session, until invalidatePRInfo drops it. Dropping it after
// PR_INFO_STALE_MAX_MS made the commit graph show the merged branches again
// every 10 minutes, until a new lookup hid them.
// After a failed lookup (timeout on a busy runner, rate limit) the branch is not
// looked up again for this long: retrying at once only adds load to the process
// pool that made it time out. Callers get the last known answer meanwhile.
const PR_FAILURE_BACKOFF_MS = 30_000;
// From this many branches without an answer in one request, the repository's
// PRs are read in one listing instead of one `gh pr list --head` per branch. A
// commit graph of a repository with ~1000 branches started 1043 lookups in one
// second; the last one waited 205 s in the process pool, holding up every other
// gh and git call of the runner. Up to here the branches go out as GraphQL
// batches of PR_BATCH_MAX_BRANCHES, together: about 0.4 s, where reading the
// PRs of a large repository takes 2-5 s.
const BULK_LOOKUP_MIN_BRANCHES = 61;

interface CachedPR extends StoredPRAnswer {
  /** How many lookups in a row said "no PR" before this one. */
  noPRRepeats: number;
}

const prInfoCache = new Map<string, CachedPR>();
const prFetchInflight = new Map<string, Promise<BranchPRInfo | null>>();
// Lookups detached by invalidatePRInfo: one that started before an
// invalidation must not write its (possibly stale) answer back afterwards.
// A lookup leaves the set when it settles, so nothing is kept per branch.
const detachedLookups = new Set<Promise<BranchPRInfo | null>>();
// When the last lookup of a branch failed, until a lookup succeeds.
const failedAt = new Map<string, number>();
// One repository listing at a time per project path, and when the last one failed.
const listingInflight = new Map<string, Promise<RepoPRListing>>();
const listingFailedAt = new Map<string, number>();
// When a listing cut at its limit did not name a branch. It may still have an
// older PR, so this is never an answer: it only keeps the same branches from
// starting the same listing again (40 of the 42 in one day did). Until
// LISTED_NO_PR_MAX_MS has passed a list leaves them alone; a lookup of the
// branch on its own still asks.
const unlistedAt = new Map<string, number>();
// Bumped by invalidatePRInfo: a listing that started before an invalidation
// stores nothing, since it may predate the PR that caused it.
let invalidations = 0;

// Per-branch lookups that start within this window are answered by one GraphQL
// call (`lookupPRsForBranches`) instead of one `gh pr list --head` each: the
// thread list and the commit graph ask for several branches at once (82% of
// lookups came in bursts of 2–10 within 2 s).
const PR_BATCH_WINDOW_MS = 50;
// Aliases per GraphQL query; a larger burst is split into several queries.
const PR_BATCH_MAX_BRANCHES = 20;
// The window in use: `null` looks every branch up on its own, 0 closes a batch
// at the end of the current tick (a microtask, untouched by fake timers).
let batchWindowMs: number | null = PR_BATCH_WINDOW_MS;

type LookupResult = Result<BranchPRInfo | null, DomainError>;

interface PendingBatch {
  projectPath: string;
  ghEnv: Record<string, string> | undefined;
  waiters: Map<string, ((result: LookupResult) => void)[]>;
  timer?: ReturnType<typeof setTimeout>;
}

const pendingBatches = new Map<string, PendingBatch>();

/** One batch per project and GitHub identity: a batch runs with one token. */
function batchKey(projectPath: string, ghEnv: Record<string, string> | undefined): string {
  return `${projectPath}::${ghEnv?.GH_TOKEN ?? ''}`;
}

/** Look up one branch's PR, joined with the others asked within the batch window. */
function batchedLookup(
  projectPath: string,
  branch: string,
  ghEnv: Record<string, string> | undefined,
): Promise<LookupResult> {
  if (batchWindowMs === null) return Promise.resolve(lookupPRForBranch(projectPath, branch, ghEnv));
  const key = batchKey(projectPath, ghEnv);
  let batch = pendingBatches.get(key);
  if (!batch) {
    const created: PendingBatch = { projectPath, ghEnv, waiters: new Map() };
    const flush = () => void flushBatch(key, created);
    if (batchWindowMs === 0) queueMicrotask(flush);
    else created.timer = setTimeout(flush, batchWindowMs);
    batch = created;
    pendingBatches.set(key, batch);
  }
  const current = batch;
  return new Promise((resolve) => {
    const waiters = current.waiters.get(branch) ?? [];
    waiters.push(resolve);
    current.waiters.set(branch, waiters);
    if (current.waiters.size >= PR_BATCH_MAX_BRANCHES) {
      clearTimeout(current.timer);
      void flushBatch(key, current);
    }
  });
}

async function flushBatch(key: string, batch: PendingBatch): Promise<void> {
  // A batch flushed early (full) is not flushed again by its timer or microtask.
  if (pendingBatches.get(key) !== batch) return;
  pendingBatches.delete(key);
  const branches = [...batch.waiters.keys()];
  if (branches.length === 0) return;
  const answer = (branch: string, result: LookupResult) => {
    for (const resolve of batch.waiters.get(branch) ?? []) resolve(result);
  };
  // A single branch keeps the plain `gh pr list --head` query.
  if (branches.length === 1) {
    answer(branches[0], await lookupPRForBranch(batch.projectPath, branches[0], batch.ghEnv));
    return;
  }
  const span = startSpan('github.pr_lookup_batch', {
    attributes: { branchCount: branches.length },
  });
  // Time waited for a place in the process pool, apart from the time `gh` ran:
  // a slow batch is either a full pool or a slow GitHub, and the fix differs.
  const queuedAt = Date.now();
  const result = await lookupPRsForBranches(batch.projectPath, branches, batch.ghEnv, () => {
    span.attributes.queueMs = Date.now() - queuedAt;
  });
  if (result.isErr()) {
    span.end('error', result.error.message);
    // Every branch of the batch fails (and backs off) as its own lookup would:
    // retrying each one with gh at once would add load to what just failed.
    for (const branch of branches) answer(branch, err(result.error));
    return;
  }
  span.end('ok');
  for (const branch of branches) answer(branch, ok(result.value.get(branch) ?? null));
}

function prCacheKey(projectPath: string, branch: string): string {
  return `${projectPath}::${branch}`;
}

/** Read cached PR info. Returns `undefined` on miss, `null` for known-no-PR, otherwise the cached value. */
export function getCachedPR(projectPath: string, branch: string): BranchPRInfo | null | undefined {
  return answerWithin(projectPath, branch, (cached) => freshFor(cached.data));
}

/**
 * {@link getCachedPR} for a list of branches: a repeated "no PR" stays fresh
 * longer. The thread or branch the user works on asks with `getCachedPR`, and
 * its answer is shared with the lists.
 */
export function getListedPR(projectPath: string, branch: string): BranchPRInfo | null | undefined {
  return answerWithin(projectPath, branch, (cached) =>
    cached.data
      ? freshFor(cached.data)
      : Math.min(PR_INFO_CACHE_TTL_MS * 2 ** cached.noPRRepeats, LISTED_NO_PR_MAX_MS),
  );
}

function answerWithin(
  projectPath: string,
  branch: string,
  freshMs: (cached: CachedPR) => number,
): BranchPRInfo | null | undefined {
  if (isDefaultBranch(branch)) return null;
  const cached = cachedEntry(projectPath, branch);
  if (!cached || Date.now() - cached.ts >= freshMs(cached)) return undefined;
  return cached.data;
}

function freshFor(data: BranchPRInfo | null): number {
  if (isMerged(data)) return Number.POSITIVE_INFINITY;
  return data && data.prState !== 'OPEN' ? PR_INFO_TERMINAL_TTL_MS : PR_INFO_CACHE_TTL_MS;
}

function isMerged(data: BranchPRInfo | null): boolean {
  return data?.prState === 'MERGED';
}

/** Whether an answer is too old to be shown at all (a merged one never is). */
function tooOldToShow(entry: StoredPRAnswer, now: number): boolean {
  return !isMerged(entry.data) && now - entry.ts >= PR_INFO_STALE_MAX_MS;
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
 * {@link PR_INFO_STALE_MAX_MS}) or is from before a restart, to show while a
 * fresh lookup revalidates it. Same `undefined` / `null` meaning as
 * {@link getCachedPR}.
 */
export function getLastKnownPR(
  projectPath: string,
  branch: string,
): BranchPRInfo | null | undefined {
  if (isDefaultBranch(branch)) return null;
  const entry =
    cachedEntry(projectPath, branch) ?? prInfoStore().get(prCacheKey(projectPath, branch));
  return entry && !tooOldToShow(entry, Date.now()) ? entry.data : undefined;
}

/**
 * The last answer for a branch however old it is, also from before a restart;
 * `undefined` when there never was one. Too old to show as a badge, but it
 * tells a branch that was asked about from one that never was.
 */
export function getRememberedPR(
  projectPath: string,
  branch: string,
): BranchPRInfo | null | undefined {
  return prInfoStore().get(prCacheKey(projectPath, branch))?.data;
}

function cachedEntry(projectPath: string, branch: string) {
  const key = prCacheKey(projectPath, branch);
  const cached = prInfoCache.get(key);
  if (cached && tooOldToShow(cached, Date.now())) {
    prInfoCache.delete(key);
    return undefined;
  }
  return cached;
}

/** Cache an answer, dropping answers too old to be shown at all. */
function storePR(key: string, data: BranchPRInfo | null): void {
  dropExpired();
  setAnswer(key, data);
  prInfoStore().put([[key, data]]);
}

function setAnswer(key: string, data: BranchPRInfo | null): void {
  const previous = prInfoCache.get(key);
  const noPRRepeats = !data && previous && !previous.data ? previous.noPRRepeats + 1 : 0;
  prInfoCache.set(key, { data, ts: Date.now(), noPRRepeats });
  unlistedAt.delete(key);
}

function dropExpired(): void {
  const now = Date.now();
  for (const [other, entry] of prInfoCache) {
    if (tooOldToShow(entry, now)) prInfoCache.delete(other);
  }
  for (const [other, at] of failedAt) {
    if (now - at >= PR_FAILURE_BACKOFF_MS) failedAt.delete(other);
  }
  for (const [other, at] of unlistedAt) {
    if (now - at >= LISTED_NO_PR_MAX_MS) unlistedAt.delete(other);
  }
}

/** Whether a listing that could not name every branch's PR left this one out recently. */
function recentlyUnlisted(key: string): boolean {
  const at = unlistedAt.get(key);
  return at !== undefined && Date.now() - at < LISTED_NO_PR_MAX_MS;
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
    const result = await batchedLookup(projectPath, branch, ghEnv);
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
 * resolves to the last answer this process got (or `null`), never to one from
 * before a restart, and the branch is retried once
 * {@link PR_FAILURE_BACKOFF_MS} has passed.
 */
export async function getPRInfoCached(
  projectPath: string,
  branch: string,
  ghEnv?: Record<string, string>,
): Promise<BranchPRInfo | null> {
  const cached = getCachedPR(projectPath, branch);
  if (cached !== undefined) return cached;
  const lastKnown = () => cachedEntry(projectPath, branch)?.data ?? null;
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
 * flight joins it, and its `onUpdate` still runs when it lands. The returned
 * promise settles once the answer is cached and `onUpdate` ran; it never rejects.
 * An answer from before an {@link invalidatePRInfo} is not reported: it would
 * clear the badge of the pull request just created.
 */
export function schedulePRLookup(opts: {
  projectPath: string;
  branch: string;
  ghEnv?: Record<string, string>;
  onUpdate?: (pr: BranchPRInfo | null) => void;
}): Promise<void> {
  const { projectPath, branch, ghEnv, onUpdate } = opts;
  const cached = getCachedPR(projectPath, branch);
  if (cached !== undefined) {
    onUpdate?.(cached);
    return Promise.resolve();
  }
  if (inFailureBackoff(prCacheKey(projectPath, branch))) return Promise.resolve();
  return fetchPR(projectPath, branch, ghEnv, true).then(
    (pr) => {
      if (getCachedPR(projectPath, branch) === pr) onUpdate?.(pr);
    },
    () => {}, // logged once by fetchPR
  );
}

/**
 * Fire-and-forget PR lookups for many branches of one project, e.g. every
 * branch of a commit graph. Below {@link BULK_LOOKUP_MIN_BRANCHES} misses each
 * branch goes through {@link schedulePRLookup}; above, one listing of the
 * repository's PRs answers them all, but for the branches a recent listing cut at
 * its limit did not name: those stay unknown and are not asked about. `onUpdate` runs per branch with its answer
 * (cached answers included), like {@link schedulePRLookup}'s. The returned
 * promise settles once every lookup has settled (stored and reported); it never
 * rejects, so a caller may wait on it or ignore it.
 */
export function schedulePRLookups(opts: {
  projectPath: string;
  branches: Iterable<string>;
  ghEnv?: Record<string, string>;
  onUpdate?: (branch: string, pr: BranchPRInfo | null) => void;
}): Promise<void> {
  const { projectPath, ghEnv, onUpdate } = opts;
  const lookUp = (branch: string) =>
    schedulePRLookup({
      projectPath,
      branch,
      ghEnv,
      onUpdate: onUpdate && ((pr) => onUpdate(branch, pr)),
    });
  // Cached answers and lookups already in flight go through the per-branch path.
  const misses: string[] = [];
  const settled: Promise<void>[] = [];
  for (const branch of new Set(opts.branches)) {
    const key = prCacheKey(projectPath, branch);
    if (getCachedPR(projectPath, branch) !== undefined || prFetchInflight.has(key))
      settled.push(lookUp(branch));
    else if (!inFailureBackoff(key)) misses.push(branch);
  }
  // Few enough to ask about each: also those no listing named.
  const asked =
    misses.length < BULK_LOOKUP_MIN_BRANCHES
      ? misses
      : misses.filter((branch) => !recentlyUnlisted(prCacheKey(projectPath, branch)));
  if (asked.length < BULK_LOOKUP_MIN_BRANCHES) {
    for (const branch of asked) settled.push(lookUp(branch));
    return Promise.all(settled).then(
      () => {},
      () => {},
    );
  }
  const startedAt = invalidations;
  const listed = fetchRepoListing(projectPath, ghEnv, asked.length)?.then(
    (listing) => {
      if (invalidations !== startedAt) return;
      dropExpired();
      const answers: [branch: string, pr: BranchPRInfo | null][] = [];
      for (const branch of asked) {
        const key = prCacheKey(projectPath, branch);
        const pr = listing.prFor(branch);
        // Past the listing's limit a branch may still have an older PR: leave it unknown.
        if (!pr && !listing.complete) {
          unlistedAt.set(key, Date.now());
          continue;
        }
        failedAt.delete(key);
        setAnswer(key, pr);
        answers.push([branch, pr]);
      }
      prInfoStore().put(answers.map(([branch, pr]) => [prCacheKey(projectPath, branch), pr]));
      for (const [branch, pr] of answers) onUpdate?.(branch, pr);
    },
    () => {}, // logged once by fetchRepoListing
  );
  if (listed) settled.push(listed);
  return Promise.all(settled).then(
    () => {},
    () => {},
  );
}

/** Start (or join) the listing of a project's PRs; undefined while a failed one backs off. */
function fetchRepoListing(
  projectPath: string,
  ghEnv: Record<string, string> | undefined,
  branchCount: number,
): Promise<RepoPRListing> | undefined {
  const inflight = listingInflight.get(projectPath);
  if (inflight) return inflight;
  const failed = listingFailedAt.get(projectPath);
  if (failed !== undefined && Date.now() - failed < PR_FAILURE_BACKOFF_MS) return undefined;
  const span = startSpan('github.pr_list_repo', { attributes: { branchCount } });
  const promise = (async () => {
    const result = await listRepoPRs(projectPath, ghEnv);
    if (result.isErr()) {
      span.end('error', result.error.message);
      listingFailedAt.set(projectPath, Date.now());
      log.warn('PR listing failed', {
        namespace: 'git-service',
        branchCount,
        error: result.error.message,
      });
      throw new Error(result.error.message);
    }
    span.attributes.complete = result.value.complete;
    span.end('ok');
    listingFailedAt.delete(projectPath);
    return result.value;
  })();
  listingInflight.set(projectPath, promise);
  const clear = () => {
    if (listingInflight.get(projectPath) === promise) listingInflight.delete(projectPath);
  };
  promise.then(clear, clear);
  return promise;
}

/**
 * Drop cached PR info for a branch in every project, e.g. right after a PR
 * was created for it, so the next status refresh shows it without waiting
 * for the TTL.
 */
export function invalidatePRInfo(branch: string): void {
  invalidations++;
  // Detach listings in flight too: their callers drop the answer (generation
  // changed), and the next caller starts a fresh listing instead of joining one.
  listingInflight.clear();
  const suffix = `::${branch}`;
  const store: PRInfoStore = prInfoStore();
  const known = [...prInfoCache.keys(), ...prFetchInflight.keys(), ...store.keys()];
  const keys = new Set(known.filter((key) => key.endsWith(suffix)));
  store.remove([...keys]);
  for (const key of unlistedAt.keys()) if (key.endsWith(suffix)) unlistedAt.delete(key);
  for (const key of keys) {
    prInfoCache.delete(key);
    failedAt.delete(key);
    // Detach a lookup already in flight: callers start a fresh one, and its
    // completion can no longer overwrite the cache.
    const inflight = prFetchInflight.get(key);
    if (inflight) detachedLookups.add(inflight);
    prFetchInflight.delete(key);
  }
}

/**
 * Test-only: the batch window (`null` looks each branch up on its own, 0 batches
 * the calls of one tick without a timer). Reset by {@link resetPRInfoCacheForTests}.
 */
export function setPRBatchWindowForTests(ms: number | null): void {
  batchWindowMs = ms;
}

/** Test-only: clear all cached and in-flight PR lookups, and forget the store in use. */
export function resetPRInfoCacheForTests(): void {
  for (const batch of pendingBatches.values()) clearTimeout(batch.timer);
  pendingBatches.clear();
  batchWindowMs = PR_BATCH_WINDOW_MS;
  prInfoCache.clear();
  setPRInfoStore(new PRInfoStore());
  prFetchInflight.clear();
  detachedLookups.clear();
  failedAt.clear();
  unlistedAt.clear();
  listingInflight.clear();
  listingFailedAt.clear();
}
