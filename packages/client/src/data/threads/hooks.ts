import type { Thread, ThreadStage } from '@funny/shared';
import { THREAD_STAGE_VALUES } from '@funny/shared/contracts/threads';
import { useMemo, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';

import { isPulse } from '@/lib/thread-variant';

import { useDataLayer, useDataQuery } from '../hooks';
import { linkedThreadQuery, NO_LINKED_THREAD } from './linked';
import {
  projectSource,
  stageSource,
  type ThreadListMetaState,
  type ThreadSourceKey,
} from './list-meta';
import { selectRowsById, threadRowIndex } from './row-index';
import { getThreadsData, type ThreadsData } from './store';
import { boardThreadIds, deriveOrderedThreads, unionIds } from './views';

/**
 * React read API for thread rows. Every hook reads the session's row index
 * (`row-index.ts`), one subscription to the threads collection, so optimistic
 * writes, confirmations and realtime changes reach every view without a
 * re-fetch. Returned rows are plain `Thread`s (no virtual props); unchanged
 * rows and unchanged lists keep their references across renders.
 */

const EMPTY_IDS: string[] = [];
const EMPTY_BY_PROJECT: Record<string, Thread[]> = {};
const PROJECT_PREFIX = 'project:';

function useThreadsData(): ThreadsData {
  return getThreadsData(useDataLayer());
}

/** Same IDs → same array, so a live query's identity only changes with the membership. */
function useStableIds(ids: readonly string[]): string[] {
  const key = ids.join('\n');
  return useMemo(() => (key ? key.split('\n') : EMPTY_IDS), [key]);
}

function useMembers(data: ThreadsData): ThreadListMetaState['members'] {
  return useStore(data.meta, (state) => state.members);
}

/** The rows of `ids` (a stable array), keyed by id, from the session's row index. */
function useRowsById(data: ThreadsData, ids: string[]): Readonly<Record<string, Thread>> {
  const index = threadRowIndex(data);
  return useSyncExternalStore(index.subscribe, () => selectRowsById(index, ids));
}

function useSourceThreads(source: ThreadSourceKey): Thread[] {
  const data = useThreadsData();
  const sourceIds = useMembers(data)[source] ?? EMPTY_IDS;
  const ids = useStableIds(sourceIds);
  const byId = useRowsById(data, ids);
  return useMemo(() => deriveOrderedThreads(byId, sourceIds), [byId, sourceIds]);
}

/** Reactive lookup for a single thread. */
export function useThreadById(threadId: string | null | undefined): Thread | undefined {
  const index = threadRowIndex(useThreadsData());
  return useSyncExternalStore(index.subscribe, () =>
    threadId ? index.getRows().get(threadId) : undefined,
  );
}

/**
 * One field of a thread's row. Unlike `useThreadById`, the reader re-renders
 * only when that field changes, not on every patch of the row (status, cost,
 * last message), so `select` must return a primitive or a stable reference.
 */
export function useThreadRowField<T>(
  threadId: string | null | undefined,
  select: (thread: Thread | undefined) => T,
): T {
  const index = threadRowIndex(useThreadsData());
  return useSyncExternalStore(index.subscribe, () =>
    select(threadId ? index.getRows().get(threadId) : undefined),
  );
}

/** A thread a message links to: its row, read once when it is not loaded. */
export type LinkedThread =
  | { status: 'loading' }
  | { status: 'found'; thread: Thread }
  | { status: 'missing' };

/**
 * The thread a link in a message opens (issue #595): the loaded row, else the
 * thread read once through the API (and adopted as a row). `missing` when it
 * cannot be read (not found, no access, request failed).
 */
export function useLinkedThread(threadId: string): LinkedThread {
  const layer = useDataLayer();
  const row = useThreadById(threadId);
  const query = useDataQuery<Thread | null>(
    row ? NO_LINKED_THREAD : linkedThreadQuery(threadId, layer),
  );
  if (row) return { status: 'found', thread: row };
  if (query.isError) return { status: 'missing' };
  if (query.data) return { status: 'found', thread: query.data };
  return { status: 'loading' };
}

/** Ordered rows of a project's list (server order). */
export function useThreadsForProject(projectId: string): Thread[] {
  return useSourceThreads(projectSource(projectId));
}

/** Ordered scratch list (most recent first). */
export function useScratchThreads(): Thread[] {
  const rows = useSourceThreads('scratch');
  return useMemo(() => rows.filter((t) => !isPulse(t)), [rows]);
}

/** Ordered "shared with me" list. */
export function useSharedThreads(): Thread[] {
  return useSourceThreads('shared');
}

const byProjectCache = new WeakMap<object, Record<string, Thread[]>>();

/**
 * `{ projectId → Thread[] }` for every loaded project list. The record and
 * each per-project array keep their references while nothing in them
 * changed. Prefer `useThreadsForProject` for a single project.
 */
export function useThreadsByProject(): Record<string, Thread[]> {
  const data = useThreadsData();
  const members = useMembers(data);
  const projectSources = useMemo(
    () =>
      // SAFETY: members is keyed by ThreadSourceKey, and list-meta.ts writes it
      // only with ThreadSourceKey keys.
      (Object.keys(members) as ThreadSourceKey[]).filter((s) => s.startsWith(PROJECT_PREFIX)),
    [members],
  );
  const ids = useStableIds(
    useMemo(() => unionIds(projectSources.map((s) => members[s])), [projectSources, members]),
  );
  const byId = useRowsById(data, ids);

  return useMemo(() => {
    if (projectSources.length === 0) return EMPTY_BY_PROJECT;
    const next: Record<string, Thread[]> = {};
    for (const source of projectSources) {
      const projectId = source.slice(PROJECT_PREFIX.length);
      if (projectId) next[projectId] = deriveOrderedThreads(byId, members[source]);
    }
    const prev = byProjectCache.get(members);
    if (prev) {
      const keys = Object.keys(next);
      if (keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === next[k])) {
        return prev;
      }
    }
    byProjectCache.set(members, next);
    return next;
  }, [byId, members, projectSources]);
}

/**
 * Loaded threads for the board and list views: one project's list, or every
 * loaded project plus scratch (not shared-with-me). With `includeSearch`, also
 * the rows the open thread search found on the server (`search` source).
 */
export function useLoadedThreads(projectFilter?: string | null, includeSearch = false): Thread[] {
  const data = useThreadsData();
  const members = useMembers(data);
  const listed = useMemo(
    () => boardThreadIds(members, projectFilter, includeSearch),
    [members, projectFilter, includeSearch],
  );
  const ids = useStableIds(listed);
  const byId = useRowsById(data, ids);
  return useMemo(() => {
    const ordered = deriveOrderedThreads(byId, ids);
    if (!projectFilter || !includeSearch) return ordered;
    return ordered.filter((t) => t.projectId === projectFilter);
  }, [byId, ids, projectFilter, includeSearch]);
}

/**
 * The loaded threads of the picked projects (the project scope): every loaded
 * thread when none is picked, as `useLoadedThreads` lists them.
 */
export function useLoadedThreadsIn(
  projectIds: readonly string[],
  options: { includeSearch?: boolean } = {},
): Thread[] {
  const threads = useLoadedThreads(
    projectIds.length === 1 ? projectIds[0] : null,
    options.includeSearch ?? false,
  );
  return useMemo(
    () =>
      projectIds.length > 1 ? threads.filter((t) => projectIds.includes(t.projectId)) : threads,
    [threads, projectIds],
  );
}

/**
 * The kanban board's threads: the loaded lists, as `useLoadedThreadsIn` reads
 * them, plus the pages its columns loaded over `columnProjectIds`.
 */
export function useBoardThreads(
  projectIds: readonly string[],
  columnProjectIds: readonly string[],
): Thread[] {
  const data = useThreadsData();
  const members = useMembers(data);
  const listed = useMemo(() => {
    const columnIds = unionIds(
      THREAD_STAGE_VALUES.map((stage) => members[stageSource(columnProjectIds, stage)]),
    );
    const projectFilter = projectIds.length === 1 ? projectIds[0] : null;
    return boardThreadIds(members, projectFilter, false, columnIds);
  }, [members, projectIds, columnProjectIds]);
  const ids = useStableIds(listed);
  const byId = useRowsById(data, ids);
  return useMemo(() => {
    const threads = deriveOrderedThreads(byId, ids);
    return projectIds.length > 1
      ? threads.filter((t) => projectIds.includes(t.projectId))
      : threads;
  }, [byId, ids, projectIds]);
}

/** The kanban columns over `columnProjectIds` the server may have more threads for. */
export function useStagesWithMore(columnProjectIds: readonly string[]): ReadonlySet<ThreadStage> {
  const data = useThreadsData();
  const members = useMembers(data);
  const totals = useStore(data.meta, (state) => state.totals);
  return useMemo(() => {
    if (columnProjectIds.length === 0) return new Set<ThreadStage>();
    return new Set(
      THREAD_STAGE_VALUES.filter((stage) => {
        const source = stageSource(columnProjectIds, stage);
        const loaded = members[source];
        return !loaded || loaded.length < (totals[source] ?? 0);
      }),
    );
  }, [members, totals, columnProjectIds]);
}

const totalsCache = new WeakMap<object, Record<string, number>>();

/** Server totals per loaded project list, `{ projectId → total }`. */
export function useProjectListTotals(): Record<string, number> {
  const data = useThreadsData();
  const totals = useStore(data.meta, (state) => state.totals);
  return useMemo(() => {
    const cached = totalsCache.get(totals);
    if (cached) return cached;
    const byProject: Record<string, number> = {};
    for (const [source, total] of Object.entries(totals)) {
      if (source.startsWith(PROJECT_PREFIX) && total !== undefined) {
        byProject[source.slice(PROJECT_PREFIX.length)] = total;
      }
    }
    totalsCache.set(totals, byProject);
    return byProject;
  }, [totals]);
}
