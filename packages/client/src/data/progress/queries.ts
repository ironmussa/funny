import type { DomainError } from '@funny/shared/errors';
import type { QueryClient } from '@tanstack/query-core';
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

/**
 * How many finished files a session keeps. A long session reads hundreds of
 * runs; past this the least recently used file is dropped, and a card that
 * mounts for it later reads it from the runner again.
 */
export const MAX_FINISHED_PROGRESS_FILES = 200;

/** Paths of the kept finished files per query client, least recently used first. */
const finishedPaths = new WeakMap<QueryClient, Set<string>>();

/** Mark a kept finished file as used now. */
export function touchFinishedProgress(path: string, client: QueryClient): void {
  const paths = finishedPaths.get(client);
  if (!paths?.delete(path)) return;
  paths.add(path);
}

/** Keeps the content of a finished run's file (see `MAX_FINISHED_PROGRESS_FILES`). */
export function rememberFinishedProgress(
  path: string,
  content: string,
  layer: DataLayer = getDataLayer(),
): void {
  const client = layer.queryClient;
  // No reader observes this key, so the default expiry would drop it.
  client.setQueryDefaults([FINISHED_KEY], { gcTime: Infinity, staleTime: Infinity });
  client.setQueryData<string>(finishedProgressKey(path), content);

  let paths = finishedPaths.get(client);
  if (!paths) {
    paths = new Set();
    finishedPaths.set(client, paths);
  }
  paths.delete(path);
  paths.add(path);
  for (const oldest of paths) {
    if (paths.size <= MAX_FINISHED_PROGRESS_FILES) break;
    paths.delete(oldest);
    client.removeQueries({ queryKey: finishedProgressKey(oldest), exact: true });
  }
}
