import type { Thread, ThreadStage } from '@funny/shared';

import { threadActivityTime } from './order';

/**
 * Derived thread views. Pure functions over canonical rows, so every view
 * places a thread by its current fields (spec: *Derived views stay consistent*).
 */

export type ThreadsByStage = Record<ThreadStage, Thread[]>;

/** The kanban column a thread is in. */
export function boardStageOf(thread: Thread): ThreadStage {
  return thread.archived ? 'archived' : thread.stage || 'backlog';
}

/**
 * Kanban columns: archived threads go to `archived` whatever their stage,
 * the rest by `stage || 'backlog'`. Each column is pinned first, then most
 * recent activity first (the server's list order).
 */
export function groupThreadsByStage(threads: readonly Thread[]): ThreadsByStage {
  const columns: ThreadsByStage = {
    backlog: [],
    planning: [],
    in_progress: [],
    review: [],
    done: [],
    archived: [],
  };
  for (const thread of threads) {
    columns[boardStageOf(thread)]?.push(thread);
  }
  // Same order as `compareThreadsForList`, with each row's activity time
  // computed once instead of re-parsing dates on every comparison.
  const activity = new Map<Thread, number>();
  const timeOf = (thread: Thread) => {
    let time = activity.get(thread);
    if (time === undefined) {
      time = threadActivityTime(thread);
      activity.set(thread, time);
    }
    return time;
  };
  for (const column of Object.values(columns)) {
    column.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || timeOf(b) - timeOf(a));
  }
  return columns;
}

/**
 * IDs listed for a board/list view: one project's list, or every loaded
 * project list plus scratch. Shared-with-me threads are not part of it.
 * With `includeSearch`, the search results follow (they may belong to another
 * project: `useLoadedThreads` keeps only the filtered project's rows).
 * `extraIds` (the pages a kanban column loaded) come last.
 */
export function boardThreadIds(
  members: Partial<Record<string, string[]>>,
  projectFilter: string | null | undefined,
  includeSearch = false,
  extraIds: readonly string[] = [],
): string[] {
  const searchIds = includeSearch ? (members.search ?? []) : [];
  if (projectFilter && searchIds.length === 0 && extraIds.length === 0)
    return members[`project:${projectFilter}`] ?? [];
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (sourceIds: readonly string[]) => {
    for (const id of sourceIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  };
  if (projectFilter) add(members[`project:${projectFilter}`] ?? []);
  else {
    for (const [source, sourceIds] of Object.entries(members)) {
      if (!sourceIds || !(source.startsWith('project:') || source === 'scratch')) continue;
      add(sourceIds);
    }
  }
  add(searchIds);
  add(extraIds);
  return ids;
}

const EMPTY_THREADS: Thread[] = [];
const orderedCache = new WeakMap<readonly string[], Thread[]>();

/**
 * Rows of `ids` in that order (skipping IDs without a row and duplicates).
 * Memoized per `ids` array: while every row in it keeps its reference the
 * same array is returned, so `memo` components and shallow comparisons skip
 * re-rendering when another list changed.
 */
export function deriveOrderedThreads(
  byId: Readonly<Record<string, Thread | undefined>>,
  ids: readonly string[] | undefined,
): Thread[] {
  if (!ids || ids.length === 0) return EMPTY_THREADS;
  const next: Thread[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const thread = byId[id];
    if (thread) next.push(thread);
  }
  const cached = orderedCache.get(ids);
  if (cached && cached.length === next.length && cached.every((t, i) => t === next[i])) {
    return cached;
  }
  orderedCache.set(ids, next);
  return next;
}

/** Union of every listed ID across the given sources, first occurrence wins. */
export function unionIds(lists: ReadonlyArray<readonly string[] | undefined>): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const id of list ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

// `setting_up` is the worktree / sandbox preparation before the agent starts;
// the thread is already active from the user's first prompt.
const ACTIVITY_RUNNING = new Set(['setting_up', 'running', 'waiting', 'pending']);
const ACTIVITY_VISIBLE = new Set([
  ...ACTIVITY_RUNNING,
  'completed',
  'failed',
  'stopped',
  'interrupted',
]);

/**
 * How the Activity section orders its threads: by last activity (running
 * threads first), by creation (newest first) or by title.
 */
export type ActivitySort = 'activity' | 'created' | 'title';

const ACTIVITY_COMPARATORS: Record<ActivitySort, (a: Thread, b: Thread) => number> = {
  activity: (a, b) => {
    const aRunning = a.status === 'running';
    const bRunning = b.status === 'running';
    if (aRunning !== bRunning) return aRunning ? -1 : 1;
    return threadActivityTime(b) - threadActivityTime(a);
  },
  created: (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }),
};

/**
 * Whether a thread is done for the sidebar: listed in "Recently done" only. A
 * pin keeps a thread in the Inbox also once it is done, until it is unpinned.
 */
function isListedAsDone(thread: Thread): boolean {
  return thread.stage === 'done' && !(thread.pinned && ACTIVITY_VISIBLE.has(thread.status));
}

/**
 * Sidebar Activity: threads that ran or are running, not archived and not
 * done, unless pinned. Pinned threads first whatever the sort; then running threads, then
 * most recent activity, so a long-running thread with an old `createdAt` stays
 * among the top entries of its project, which the list cuts.
 */
export function selectActivityThreads(
  threads: readonly Thread[],
  sort: ActivitySort = 'activity',
): Thread[] {
  const seen = new Set<string>();
  const visible: Thread[] = [];
  for (const thread of threads) {
    if (seen.has(thread.id)) continue;
    if (!ACTIVITY_VISIBLE.has(thread.status) || thread.archived || isListedAsDone(thread)) continue;
    seen.add(thread.id);
    visible.push(thread);
  }
  const compare = ACTIVITY_COMPARATORS[sort];
  visible.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || compare(a, b));
  return visible;
}

/** How many threads that ended the sidebar's Inbox shows, besides the pinned and the running ones. */
const INBOX_LIMIT = 8;

/**
 * The sidebar's Inbox, from Activity's threads: the pinned ones, in their order,
 * then the ones at work or waiting for the user, then the last ones that ended,
 * newest first. Neither reading a thread nor running it again takes it out: only
 * newer ones do. All but the pinned ones are listed under their project too.
 */
export function selectInboxThreads(activity: readonly Thread[], limit = INBOX_LIMIT): Thread[] {
  const pinned = activity.filter((thread) => thread.pinned);
  const others = activity
    .filter((thread) => !thread.pinned)
    .sort((a, b) => threadActivityTime(b) - threadActivityTime(a));
  const running = others.filter((thread) => ACTIVITY_RUNNING.has(thread.status));
  const ended = others.filter(
    (thread) => !ACTIVITY_RUNNING.has(thread.status) && !!thread.completedAt,
  );
  return [...pinned, ...running, ...ended.slice(0, limit)];
}

/** How many threads the sidebar "Recently done" list shows. */
const RECENT_DONE_LIMIT = 5;

/** When a done thread last changed: its move to done updates `updatedAt`. */
function doneTime(thread: Thread): number {
  const updated = Date.parse(thread.updatedAt);
  return Number.isNaN(updated) ? threadActivityTime(thread) : updated;
}

/**
 * Sidebar "Recently done": the threads moved to the done stage, not archived,
 * most recently changed first. The Activity list leaves them out; a pinned one
 * is in the Inbox instead.
 */
export function selectRecentDoneThreads(
  threads: readonly Thread[],
  limit = RECENT_DONE_LIMIT,
): Thread[] {
  const seen = new Set<string>();
  const done: Thread[] = [];
  for (const thread of threads) {
    if (seen.has(thread.id) || thread.archived || !isListedAsDone(thread)) continue;
    seen.add(thread.id);
    done.push(thread);
  }
  done.sort((a, b) => doneTime(b) - doneTime(a));
  return done.slice(0, limit);
}
