/**
 * @domain subdomain: Runner ↔ Server Communication
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * What a runner does once per process as soon as it reaches its server: resume
 * the threads its restart interrupted, and watch the active ones. The server
 * may be away when the runner starts, so each job waits for the first active
 * session and is tried again until it succeeded once. A reconnection never
 * runs one again.
 */

import { retryAsync } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../lib/logger.js';
import { rehydrateWatchers } from './git-watcher-service.js';
import { createStaleThreadResume } from './stale-thread-resume.js';

const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 60_000;

const retryDelay = (retry: number): number =>
  Math.min(RETRY_BASE_MS * 2 ** (retry - 1), RETRY_MAX_MS);

export interface StartupRecovery {
  /** End the pending waits and retries (runner shutdown). */
  stop(): void;
  /** Settles when both jobs succeeded, or were stopped. Never rejects. */
  done: Promise<void>;
}

export function startStartupRecovery(
  sessionActive: Promise<void>,
  delayMs: (retry: number) => number = retryDelay,
): StartupRecovery {
  const controller = new AbortController();

  const runOnce = async (job: string, attempt: (signal: AbortSignal) => Promise<void>) => {
    await sessionActive;
    try {
      // Attempts of one job follow each other: the next starts after a failure.
      await retryAsync(attempt, {
        signal: controller.signal,
        unref: true,
        delayMs,
        onRetry: (error, retry, delay) =>
          log.warn(`Startup recovery failed, retrying: ${job}`, {
            namespace: 'server',
            job,
            retry,
            delayMs: delay,
            error: errorMessage(error),
          }),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      log.error(`Startup recovery failed: ${job}`, {
        namespace: 'server',
        job,
        error: errorMessage(error),
      });
    }
  };

  const watchedProjects = new Set<string>();
  const jobs = [
    runOnce('git watchers', (signal) => rehydrateWatchers(watchedProjects, signal)),
    runOnce('interrupted threads', createStaleThreadResume()),
  ];
  return {
    stop: () => controller.abort(),
    done: Promise.all(jobs).then(() => undefined),
  };
}
