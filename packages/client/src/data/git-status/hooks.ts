import type { GitStatusInfo, Thread } from '@funny/shared';
import { eq } from '@tanstack/db';
import { useLiveQuery } from '@tanstack/react-db';
import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';

import { useDataLayer } from '../hooks';
import { liveQueryKey } from '../live-query-key';
import { readThreadRow } from '../threads/read';
import { getThreadsData } from '../threads/store';
import { ensureStatusForThreads, fetchForProject } from './actions';
import {
  readCheckoutChanges,
  type Checkout,
  type CheckoutChanges,
  type CheckoutsView,
} from './checkouts';
import {
  branchKey,
  gitStatusForThreadFromState,
  gitStatusSidebarFingerprint,
  type GitStatusMaps,
  type ProjectGitStatus,
} from './keys';
import { withoutId } from './read';
import {
  clearGitStatusScope,
  getGitStatusData,
  setGitStatusScope,
  type GitStatusScope,
} from './store';

/**
 * React reads of git status (live queries over the git-status collections).
 *
 * A read of threads' statuses DECLARES those threads: the hook registers them
 * as this view's scope, asks for the ones that have no status yet, and drops
 * the registration on unmount. The bulk request of a project covers exactly
 * what mounted views declared (`fetchForProject`), so a view cannot show a
 * status nothing asked for, and nothing is asked that no view shows.
 *
 * - `useGitStatuses(threads)`: a list or a column, by thread id.
 * - `useGitStatusForThread(thread)`: one row or card.
 * - `useGitStatusMaps(wholeProjects)`: every status, for filters and counts;
 *   names the projects it needs whole.
 * - `useOpenThreadGitStatus(threadId)`: the open thread, whose own request the
 *   thread view makes (`fetchForThread`); it declares nothing.
 */

/** Register `scopeKey` (the JSON entries of a scope) while mounted. */
function useDeclaredScope(scopeKey: string): void {
  const consumerId = useId();
  useEffect(() => {
    const scope: GitStatusScope = Object.fromEntries(JSON.parse(scopeKey));
    setGitStatusScope(consumerId, scope);
    // A view that needs a whole project asks for it: an earlier request may
    // have covered only the rows another view shows.
    for (const [projectId, entry] of Object.entries(scope)) {
      if (entry === 'all') void fetchForProject(projectId);
    }
  }, [consumerId, scopeKey]);
  useEffect(() => () => clearGitStatusScope(consumerId), [consumerId]);
}

/** Stable, content-based key of the threads a view shows: `[[projectId, ids], ...]` sorted. */
function threadsScopeKey(threads: ReadonlyArray<{ id: string; projectId?: string | null }>) {
  const byProject = new Map<string, string[]>();
  for (const thread of threads) {
    if (!thread.projectId) continue;
    const ids = byProject.get(thread.projectId) ?? [];
    ids.push(thread.id);
    byProject.set(thread.projectId, ids);
  }
  return JSON.stringify(
    [...byProject.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([projectId, ids]) => [projectId, ids.sort()]),
  );
}

const NO_THREADS: Thread[] = [];

/** Declare `threads` as shown by this view, and ask for the ones without a status. */
function useDeclaredThreads(threads: readonly Thread[]): void {
  const layer = useDataLayer();
  // Registered before the request below is built, so it covers them.
  useDeclaredScope(threadsScopeKey(threads));
  useEffect(() => {
    ensureStatusForThreads(threads, layer);
  }, [threads, layer]);
}

/**
 * Every status by branch key and the thread → branch key mapping, for views
 * that filter or count by git state. `wholeProjects` are the projects whose
 * every thread this view needs (none: it reads what other views asked for).
 */
export function useGitStatusMaps(wholeProjects: readonly string[]): GitStatusMaps {
  useDeclaredScope(JSON.stringify([...wholeProjects].sort().map((id) => [id, 'all'])));
  return useAllStatuses();
}

function useAllStatuses(): GitStatusMaps {
  const data = getGitStatusData(useDataLayer());
  const { data: statusRows } = useLiveQuery({
    queryKey: liveQueryKey('git-status:useAllStatuses', data.statuses.collection),
    query: (q) => q.from({ s: data.statuses.collection }),
  });
  const { data: keyRows } = useLiveQuery({
    queryKey: liveQueryKey('git-status:useAllStatuses', data.threadKeys.collection),
    query: (q) => q.from({ k: data.threadKeys.collection }),
  });
  const statusByBranch = useMemo(() => {
    const out: Record<string, GitStatusInfo> = {};
    for (const row of statusRows ?? []) {
      const plain = data.statuses.fromRow(row);
      out[plain.id] = withoutId(plain);
    }
    return out;
  }, [statusRows, data]);
  const threadToBranchKey = useMemo(() => {
    const out: Record<string, string> = {};
    for (const row of keyRows ?? []) out[row.id] = row.branchKey;
    return out;
  }, [keyRows]);
  return useMemo(
    () => ({ statusByBranch, threadToBranchKey }),
    [statusByBranch, threadToBranchKey],
  );
}

/**
 * The statuses of the threads a list or a column shows, by thread id. Pass
 * `visible = false` while the view is hidden: it then asks for nothing.
 */
export function useGitStatuses(
  threads: readonly Thread[],
  visible = true,
): Record<string, GitStatusInfo> {
  useDeclaredThreads(visible ? threads : NO_THREADS);
  // Branch keys computed from the rows, so a status shows before the server's
  // thread → branch mapping (which needs a request per thread) is there.
  const threadBranchKeys = useMemo(
    () => new Map(threads.map((thread) => [thread.id, branchKey(thread)])),
    [threads],
  );
  const maps = useAllStatuses();
  // Fingerprint these threads and their statuses, so a change to an unrelated
  // thread's status, or a new array of the same threads (a virtual list builds
  // one per render), keeps the returned object stable.
  const { fingerprint, statuses } = useMemo(() => {
    let fp = '';
    for (const [id, fallbackBk] of threadBranchKeys) {
      const status = maps.statusByBranch[maps.threadToBranchKey[id] ?? fallbackBk];
      fp += status ? `${gitStatusSidebarFingerprint(id, status)},` : `${id},`;
    }
    const result: Record<string, GitStatusInfo> = {};
    for (const thread of threads) {
      const status = gitStatusForThreadFromState(maps, thread);
      if (status) result[thread.id] = status;
    }
    return { fingerprint: fp, statuses: result };
  }, [maps, threads, threadBranchKeys]);

  // Hand out a new object only when the fingerprint changes; otherwise callers
  // keep the one they already have.
  const [stable, setStable] = useState({ fingerprint, statuses });
  if (stable.fingerprint === fingerprint) return stable.statuses;
  setStable({ fingerprint, statuses });
  return statuses;
}

/** The status of the thread one row or card shows. */
export function useGitStatusForThread(thread: Thread | undefined): GitStatusInfo | undefined {
  useDeclaredThreads(useMemo(() => (thread ? [thread] : NO_THREADS), [thread]));
  return useOpenThreadGitStatus(thread?.id);
}

/**
 * Git status of the open thread: threadId → branch key (the server's mapping,
 * else computed from the thread row, so a sibling on the same branch shows
 * cached status before its own request) → status. Read only: the thread view
 * requests it (`fetchForThread`), since a sandbox thread's status is never
 * part of its project's bulk request.
 */
export function useOpenThreadGitStatus(threadId: string | undefined): GitStatusInfo | undefined {
  const layer = useDataLayer();
  const data = getGitStatusData(layer);
  const tid = threadId ?? '';
  const { data: keyRows } = useLiveQuery({
    queryKey: liveQueryKey('git-status:useOpenThreadGitStatus', data.threadKeys.collection, tid),
    query: (q) => q.from({ k: data.threadKeys.collection }).where(({ k }) => eq(k.id, tid)),
  });
  const mapped = keyRows?.[0]?.branchKey;
  const row = threadId ? readThreadRow(threadId, layer) : undefined;
  const bk = mapped ?? (row ? branchKey(row) : '');
  const { data: statusRows } = useLiveQuery({
    queryKey: liveQueryKey('git-status:useOpenThreadGitStatus', data.statuses.collection, bk),
    query: (q) => q.from({ s: data.statuses.collection }).where(({ s }) => eq(s.id, bk)),
  });
  const status = statusRows?.[0];
  return useMemo(
    () => (status ? withoutId(data.statuses.fromRow(status)) : undefined),
    [status, data],
  );
}

/** Git status of a project root. */
export function useProjectGitStatus(
  projectId: string | null | undefined,
): ProjectGitStatus | undefined {
  const data = getGitStatusData(useDataLayer());
  const id = projectId ?? '';
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('git-status:useProjectGitStatus', data.projects.collection, id),
    query: (q) => q.from({ p: data.projects.collection }).where(({ p }) => eq(p.id, id)),
  });
  const row = rows?.[0];
  return useMemo(() => (row ? withoutId(data.projects.fromRow(row)) : undefined), [row, data]);
}

/**
 * The uncommitted changes of a repository's checkouts (`checkouts.ts`), and the
 * branches of the ones the caller must ask for (`fetchCheckoutStats`). While
 * `enabled`, the threads it reads count as shown, so their status is kept
 * fresh. The same object until something in it changes: every commit row of
 * the graph is memoized on what is made of it.
 */
export function useCheckoutChanges(
  { threadId, projectModeId, repositoryKey }: CheckoutsView,
  checkouts: readonly Checkout[],
  enabled: boolean,
): CheckoutChanges {
  const layer = useDataLayer();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const data = getGitStatusData(layer);
      const subscriptions = [
        data.statuses.collection.subscribeChanges(onChange),
        data.threadKeys.collection.subscribeChanges(onChange),
        data.projects.collection.subscribeChanges(onChange),
        data.checkoutStats.collection.subscribeChanges(onChange),
        getThreadsData(layer).collection.subscribeChanges(onChange),
      ];
      return () => {
        for (const subscription of subscriptions) subscription.unsubscribe();
      };
    },
    [layer],
  );
  const snapshot = useSyncExternalStore(subscribe, () =>
    enabled
      ? JSON.stringify(
          readCheckoutChanges({ threadId, projectModeId, repositoryKey }, checkouts, layer),
        )
      : NO_CHECKOUT_CHANGES,
  );
  // SAFETY: the snapshot is a CheckoutChanges written just above.
  const changes = useMemo(() => JSON.parse(snapshot) as CheckoutChanges, [snapshot]);

  const projectId = threadId ? readThreadRow(threadId, layer)?.projectId : projectModeId;
  const readsKey = JSON.stringify(
    projectId && changes.threadIds.length > 0 ? [[projectId, [...changes.threadIds].sort()]] : [],
  );
  useDeclaredScope(readsKey);
  useEffect(() => {
    // Their status may be old: no view needed it. A fresh one is reused.
    for (const [id] of JSON.parse(readsKey)) void fetchForProject(id, false, layer);
  }, [readsKey, layer]);
  return changes;
}

const NO_CHECKOUT_CHANGES = JSON.stringify({ stats: [], threadIds: [], uncovered: [] });
