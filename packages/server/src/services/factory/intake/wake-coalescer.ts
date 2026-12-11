/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Per-repository wake coalescing and adaptive polling interval
 * (openspec factory-definition-and-measurement, D6):
 * - A burst of webhook deliveries for one repository within 1 second wakes its
 *   factories once.
 * - Repositories that received a webhook in the last 10 minutes poll every
 *   5 minutes; all others poll every 1 minute.
 */

const WEBHOOK_COALESCE_WINDOW_MS = 1_000;
export const WEBHOOK_RECENT_WINDOW_MS = 10 * 60 * 1000;
export const POLL_INTERVAL_WITH_WEBHOOK_MS = 5 * 60 * 1000;
export const POLL_INTERVAL_FALLBACK_MS = 60 * 1000;

/**
 * Compute the polling interval for a repository given its last webhook
 * delivery timestamp (epoch ms) or null if none was ever seen.
 */
export function pollIntervalForRepository(
  lastDeliveryMs: number | null,
  nowMs: number = Date.now(),
): number {
  if (lastDeliveryMs !== null && nowMs - lastDeliveryMs <= WEBHOOK_RECENT_WINDOW_MS) {
    return POLL_INTERVAL_WITH_WEBHOOK_MS;
  }
  return POLL_INTERVAL_FALLBACK_MS;
}

export interface RepositoryWakeCoalescer {
  /** Schedule a wake for `repository`, coalescing bursts within `windowMs`. */
  notify(repository: string): void;
  /** Cancel all pending timers (e.g. on shutdown). */
  clear(): void;
}

/**
 * Coalesces rapid webhook deliveries per repository into a single `onWake` call
 * per `windowMs` (default 1 second).
 */
export function createRepositoryWakeCoalescer(options: {
  windowMs?: number;
  onWake: (repository: string) => void | Promise<void>;
}): RepositoryWakeCoalescer {
  const windowMs = options.windowMs ?? WEBHOOK_COALESCE_WINDOW_MS;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  return {
    notify(repository) {
      const key = repository.trim().toLowerCase();
      if (!key || timers.has(key)) return;
      const timer = setTimeout(() => {
        timers.delete(key);
        void Promise.resolve(options.onWake(repository));
      }, windowMs);
      timers.set(key, timer);
    },

    clear() {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    },
  };
}
