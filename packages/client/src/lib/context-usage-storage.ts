import { createClientLogger } from './client-logger';
import type { ContextUsage } from './context-usage-types';

const log = createClientLogger('context-usage-storage');
const KEY_PREFIX = 'funny:contextUsage:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Threads that keep their breakdown (a row per tool, skill and agent: up to
 * tens of KB). Kept for every thread of a week they filled the browser's 5 MB,
 * and nothing else could be saved. The others keep their totals.
 */
const BREAKDOWNS_KEPT = 50;
const BREAKDOWNS_KEPT_WHEN_FULL = 10;

interface Persisted extends ContextUsage {
  savedAt: number;
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

export function loadContextUsage(threadId: string): ContextUsage | undefined {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + threadId);
    if (!raw) return undefined;
    // SAFETY: the value was written by saveContextUsage as a Persisted; the check
    // below drops anything whose cumulativeInputTokens is not a number.
    const parsed = JSON.parse(raw) as Persisted;
    if (!parsed || !isNumber(parsed.cumulativeInputTokens)) return undefined;
    if (Date.now() - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(KEY_PREFIX + threadId);
      return undefined;
    }
    const usage: ContextUsage = {
      cumulativeInputTokens: parsed.cumulativeInputTokens,
      lastInputTokens: parsed.lastInputTokens,
      lastOutputTokens: parsed.lastOutputTokens,
      breakdown: parsed.breakdown || undefined,
    };
    if (parsed.provider) usage.provider = parsed.provider;
    if (parsed.model) usage.model = parsed.model;
    if (isNumber(parsed.maxTokens) && parsed.maxTokens > 0) usage.maxTokens = parsed.maxTokens;
    return usage;
  } catch (err) {
    log.warn('load failed', { threadId, error: String(err) });
    return undefined;
  }
}

/** One warning per page load: a full storage fails on every event of a running agent. */
let saveFailureReported = false;

export function saveContextUsage(threadId: string, usage: ContextUsage): void {
  try {
    const payload: Persisted = { ...usage, savedAt: Date.now() };
    saveMakingRoom(KEY_PREFIX + threadId, JSON.stringify(payload));
  } catch (err) {
    if (saveFailureReported) return;
    saveFailureReported = true;
    log.warn('save failed', { threadId, error: String(err) });
  }
}

/**
 * Write a value to `localStorage`. When the storage is full, drop the saved
 * breakdowns of all but the newest threads, by far its largest part, and try
 * once more. Throws when the value still does not fit.
 */
export function saveMakingRoom(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    trimContextUsage(Date.now(), BREAKDOWNS_KEPT_WHEN_FULL);
    localStorage.setItem(key, value);
  }
}

/** Forget a thread's saved usage (the thread was deleted or is gone for this user). */
export function removeContextUsage(threadId: string): void {
  try {
    localStorage.removeItem(KEY_PREFIX + threadId);
  } catch (err) {
    log.warn('remove failed', { threadId, error: String(err) });
  }
}

/**
 * Remove every saved usage older than `MAX_AGE_MS`, and any entry that does
 * not parse. `loadContextUsage` only expires the thread it reads, so a thread
 * never opened again kept its entry for good. Of the rest, only the newest
 * keep their breakdown. Returns how many entries were removed.
 */
export function sweepExpiredContextUsage(now: number = Date.now()): number {
  try {
    return trimContextUsage(now, BREAKDOWNS_KEPT);
  } catch (err) {
    log.warn('sweep failed', { error: String(err) });
    return 0;
  }
}

function trimContextUsage(now: number, breakdownsKept: number): number {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  const fresh: { key: string; entry: Persisted }[] = [];
  let removed = 0;
  for (const key of keys) {
    if (!key?.startsWith(KEY_PREFIX)) continue;
    const entry = readFreshEntry(localStorage.getItem(key), now);
    if (entry) {
      fresh.push({ key, entry });
    } else {
      localStorage.removeItem(key);
      removed++;
    }
  }
  fresh.sort((a, b) => b.entry.savedAt - a.entry.savedAt);
  for (const { key, entry } of fresh.slice(breakdownsKept)) {
    if (!entry.breakdown) continue;
    const { breakdown: _dropped, ...totals } = entry;
    localStorage.setItem(key, JSON.stringify(totals));
  }
  return removed;
}

/** The entry, or null when it expired or does not parse. */
function readFreshEntry(raw: string | null, now: number): Persisted | null {
  if (!raw) return null;
  try {
    // SAFETY: the value was written by saveContextUsage as a Persisted; an
    // entry without a numeric savedAt is treated as expired.
    const parsed = JSON.parse(raw) as Persisted | null;
    return parsed && isNumber(parsed.savedAt) && now - parsed.savedAt <= MAX_AGE_MS ? parsed : null;
  } catch {
    return null;
  }
}
