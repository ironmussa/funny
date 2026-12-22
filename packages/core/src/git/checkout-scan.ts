/**
 * Working-tree scans, one at a time per checkout, reported to one listener
 * (the runner's telemetry): how long each waited, how long it took and how
 * many changed files it found.
 */

import { resolve } from 'path';

import { createConcurrencyLimiter } from '@funny/shared/async';

export type CheckoutScanKind = 'status_summary' | 'diff_summary' | 'uncommitted_stats';

export interface CheckoutScanResult {
  /** Time spent waiting for the checkout's other scans and for a slot. */
  queuedMs: number;
  /** Changed files found; absent when the scan failed. */
  files?: number;
  error?: string;
}

/** Called when a scan starts; what it returns is called when the scan ends. */
export type CheckoutScanListener = (scan: {
  kind: CheckoutScanKind;
  cwd: string;
}) => (result: CheckoutScanResult) => void;

let listener: CheckoutScanListener | null = null;

/** Set the process's one listener of working-tree scans (null removes it). */
export function setCheckoutScanListener(next: CheckoutScanListener | null): void {
  listener = next;
}

/** Runs scans serially per checkout, each inside a slot `takeSlot` gives. */
export function createCheckoutScanner(takeSlot: <T>(work: () => Promise<T>) => Promise<T>) {
  const queues = new Map<
    string,
    { limit: ReturnType<typeof createConcurrencyLimiter>; users: number }
  >();

  return async function scanCheckout<T>(
    kind: CheckoutScanKind,
    cwd: string,
    work: () => Promise<T>,
    countFiles: (result: T) => number,
  ): Promise<T> {
    const checkout = resolve(cwd);
    const queue = queues.get(checkout) ?? { limit: createConcurrencyLimiter(1), users: 0 };
    queues.set(checkout, queue);
    queue.users++;
    const askedAt = performance.now();
    try {
      return await queue.limit(() =>
        takeSlot(async () => {
          const queuedMs = Math.round(performance.now() - askedAt);
          const end = listener?.({ kind, cwd });
          try {
            const result = await work();
            end?.({ queuedMs, files: countFiles(result) });
            return result;
          } catch (error) {
            end?.({ queuedMs, error: String(error) });
            throw error;
          }
        }),
      );
    } finally {
      queue.users--;
      if (queue.users === 0) queues.delete(checkout);
    }
  };
}
