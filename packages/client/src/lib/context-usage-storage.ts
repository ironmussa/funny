import { createClientLogger } from './client-logger';
import type { ContextUsage } from './context-usage-types';

const log = createClientLogger('context-usage-storage');
const KEY_PREFIX = 'funny:contextUsage:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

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

export function saveContextUsage(threadId: string, usage: ContextUsage): void {
  try {
    const payload: Persisted = { ...usage, savedAt: Date.now() };
    localStorage.setItem(KEY_PREFIX + threadId, JSON.stringify(payload));
  } catch (err) {
    log.warn('save failed', { threadId, error: String(err) });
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
 * never opened again kept its entry for good. Returns how many were removed.
 */
export function sweepExpiredContextUsage(now: number = Date.now()): number {
  try {
    const expired: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(KEY_PREFIX)) continue;
      if (isExpiredEntry(localStorage.getItem(key), now)) expired.push(key);
    }
    for (const key of expired) localStorage.removeItem(key);
    return expired.length;
  } catch (err) {
    log.warn('sweep failed', { error: String(err) });
    return 0;
  }
}

function isExpiredEntry(raw: string | null, now: number): boolean {
  if (!raw) return true;
  try {
    // SAFETY: the value was written by saveContextUsage as a Persisted; an
    // entry without a numeric savedAt is treated as expired.
    const parsed = JSON.parse(raw) as Partial<Persisted> | null;
    return !isNumber(parsed?.savedAt) || now - parsed.savedAt > MAX_AGE_MS;
  } catch {
    return true;
  }
}
