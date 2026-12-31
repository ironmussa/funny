import type { JsonValidationResult } from '@funny/shared/json-validation';
import { useEffect, useMemo, useState } from 'react';

import { fetchProgressFile, rememberFinishedProgress } from '@/data/progress/queries';
import { readFinishedProgress } from '@/data/progress/read';
import { createClientLogger } from '@/lib/client-logger';

const log = createClientLogger('progress-file');

/** How often a running progress file is re-read. */
export const PROGRESS_POLL_MS = 1_000;

/**
 * Reads of a file that has never existed before the hook gives up. A runner
 * writes a run's file before it announces it (one from before 2026-12-29 did
 * not, so its live run can answer 404 for a moment); a file still missing after
 * this many reads was cleaned up.
 */
export const MAX_MISSING_READS = 10;

/** What one read of the progress file found. */
export interface ProgressRead {
  /** The file was read and parsed. */
  parsed: boolean;
  /** The parsed run is still going (only meaningful when `parsed`). */
  running: boolean;
  /** The runner answered that the file does not exist. */
  missing: boolean;
  /** Consecutive reads, this one included, that found no file. */
  missingReads: number;
  /** A snapshot was read at some point. */
  hasSnapshot: boolean;
}

/**
 * Whether to read the file again. A finished run stops; a file that is gone
 * (once seen, or never there after `MAX_MISSING_READS` reads) stops, since the
 * card shows its summary instead; any other failure (the runner briefly
 * unreachable) retries.
 */
export function keepPollingProgress(read: ProgressRead): boolean {
  if (read.parsed) return read.running;
  if (read.missing) return !read.hasSnapshot && read.missingReads < MAX_MISSING_READS;
  return true;
}

export type ProgressFileState<T> =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; progress: T };

/**
 * Follows a progress file a runner rewrites while it runs (test or task
 * progress): reads it through the open thread's runner, and again every second
 * while `isRunning` says the run is still going (`keepPollingProgress`). Keeps the last good snapshot
 * when a read fails mid-run (the file is replaced atomically, but the runner can
 * be briefly unreachable).
 *
 * A finished run's file never changes again: its content is kept for the
 * session (`data/progress`), and a card that mounts later shows it without
 * asking the runner.
 *
 * Nothing is read while `enabled` is false (the card is far from the visible
 * area): the state stays `loading`. A transcript mounts all its cards at once,
 * and one read per card filled the runner's request limit on every page load.
 */
export function useProgressFile<T>(
  path: string | null,
  parse: (raw: string) => JsonValidationResult<T>,
  isRunning: (progress: T) => boolean,
  enabled = true,
): ProgressFileState<T> {
  const [state, setState] = useState<ProgressFileState<T>>({ kind: 'loading' });

  // Read once per mount: a run that finishes while mounted is already in `state`.
  const finished = useMemo(() => {
    const content = path ? readFinishedProgress(path) : undefined;
    const parsed = content === undefined ? undefined : parse(content);
    return parsed?.ok ? parsed.value : undefined;
  }, [path, parse]);

  // The cleanup clears the pending poll timeout, and cancelled stops a read in flight.
  // react-doctor-disable-next-line effect-needs-cleanup
  useEffect(() => {
    if (!path || !enabled || finished !== undefined) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hasSnapshot = false;
    let warned = false;
    let missingReads = 0;

    const poll = async () => {
      const result = await fetchProgressFile(path);
      if (cancelled) return;
      const missing = result.isErr() && result.error.type === 'NOT_FOUND';
      missingReads = missing ? missingReads + 1 : 0;
      const parsed = result.isOk()
        ? parse(result.value)
        : { ok: false as const, error: result.error.message };

      if (parsed.ok) {
        hasSnapshot = true;
        setState({ kind: 'ready', progress: parsed.value });
      } else if (hasSnapshot) {
        // Mid-run failures are expected noise (runner hiccup): keep the last snapshot.
        log.debug('progress read failed, keeping last snapshot', { path, error: parsed.error });
      } else {
        if (!warned) log.warn('progress file unreadable', { path, error: parsed.error });
        warned = true;
        setState({ kind: 'error', message: parsed.error });
      }

      const again = keepPollingProgress({
        parsed: parsed.ok,
        running: parsed.ok && isRunning(parsed.value),
        missing,
        missingReads,
        hasSnapshot,
      });
      if (again) {
        timer = setTimeout(poll, PROGRESS_POLL_MS);
      } else if (parsed.ok && result.isOk()) {
        rememberFinishedProgress(path, result.value);
        log.info('run finished', { path });
      } else {
        log.info('progress file gone, stopped following it', { path, missingReads });
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Callers pass module-level `parse` / `isRunning`, so they never change.
  }, [path, parse, isRunning, finished, enabled]);

  if (!path) return { kind: 'error', message: 'invalid' };
  return finished === undefined ? state : { kind: 'ready', progress: finished };
}
