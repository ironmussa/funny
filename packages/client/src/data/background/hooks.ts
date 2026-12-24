import type { Job, Watcher } from '@funny/shared';
import { eq } from '@tanstack/db';
import { useLiveQuery } from '@tanstack/react-db';
import { useMemo } from 'react';

import type { EntityStore } from '../entities';
import { useDataLayer, useDataQuery } from '../hooks';
import { liveQueryKey } from '../live-query-key';
import { jobLastLineQuery } from './job-log';
import { getJobsData, getWatchersData } from './store';

/**
 * React reads of jobs and watchers, keyed by id (the shape the activity panel
 * and `watcher-utils` selectors take). Unchanged rows keep their reference.
 */

/** The one empty result, so an empty list keeps its reference. */
const EMPTY: Record<string, never> = {};

function toById<T extends { id: string }>(rows: readonly T[] | undefined, data: EntityStore<T>) {
  if (!rows || rows.length === 0) return EMPTY;
  return Object.fromEntries(rows.map((row) => [row.id, data.fromRow(row)]));
}

function useById<T extends { id: string }>(data: EntityStore<T>): Record<string, T> {
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('background:useById', data.collection),
    query: (q) => q.from({ row: data.collection }),
  });
  return useMemo(() => toById(rows, data), [rows, data]);
}

function useByIdForThread<T extends { id: string; threadId: string }>(
  data: EntityStore<T>,
  threadId: string,
): Record<string, T> {
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('background:useByIdForThread', data.collection, threadId),
    query: (q) => q.from({ row: data.collection }).where(({ row }) => eq(row.threadId, threadId)),
  });
  return useMemo(() => toById(rows, data), [rows, data]);
}

export function useJobsById(): Record<string, Job> {
  return useById(getJobsData(useDataLayer()));
}

export function useWatchersById(): Record<string, Watcher> {
  return useById(getWatchersData(useDataLayer()));
}

/** One thread's jobs, keyed by id. */
export function useThreadJobsById(threadId: string): Record<string, Job> {
  return useByIdForThread(getJobsData(useDataLayer()), threadId);
}

/**
 * The last line a job printed, refetched while the reader is mounted and
 * `enabled`; null until the first read, and for a job that printed nothing.
 */
export function useJobLastLine(jobId: string, enabled: boolean): string | null {
  return useDataQuery({ ...jobLastLineQuery(jobId), enabled }).data?.line ?? null;
}

/** One thread's watchers, keyed by id. */
export function useThreadWatchersById(threadId: string): Record<string, Watcher> {
  return useByIdForThread(getWatchersData(useDataLayer()), threadId);
}
