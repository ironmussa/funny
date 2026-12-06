import type { DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { systemApi } from '@/lib/api/system';

import type { DataLayer } from '../data-layer';
import { toDomainError, unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * Progress files a runner rewrites while a test or task run is going, as
 * session queries. A run that is still going is read again every second by
 * `hooks/use-progress-file.ts`; a finished run's file never changes again, so
 * its content is kept for the session and a card that mounts later (a reload
 * of the view, another grid column, a view switch) does not ask the runner
 * for it. A thread with 34 finished checks used to issue 34 reads on every
 * mount of its transcript, which queued behind each other for seconds.
 */

const FINISHED_KEY = 'progress-file-finished';

export function finishedProgressKey(path: string) {
  return [FINISHED_KEY, path] as const;
}

/**
 * Reads the file now. Callers asking for the same file at the same moment
 * (two cards of one run, React's development double mount) share one request.
 */
export function fetchProgressFile(
  path: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<string, DomainError> {
  return ResultAsync.fromPromise(
    layer.queryClient.fetchQuery({
      queryKey: ['progress-file', path] as const,
      queryFn: () => unwrapResult(systemApi.readFile(path)).then((file) => file.content),
      // Never served from cache: a running file changes between reads.
      staleTime: 0,
      gcTime: 0,
    }),
    toDomainError,
  );
}

/** Keeps the content of a finished run's file for the rest of the session. */
export function rememberFinishedProgress(
  path: string,
  content: string,
  layer: DataLayer = getDataLayer(),
): void {
  // No reader observes this key, so the default expiry would drop it.
  layer.queryClient.setQueryDefaults([FINISHED_KEY], { gcTime: Infinity, staleTime: Infinity });
  layer.queryClient.setQueryData<string>(finishedProgressKey(path), content);
}
