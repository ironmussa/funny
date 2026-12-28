import type { GitStatusInfo, Thread } from '@funny/shared';
import { rootCheckoutKey } from '@funny/shared/git-checkout';
import { eq } from '@tanstack/db';
import { useLiveQuery } from '@tanstack/react-db';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useStableCallback } from '@/hooks/use-stable-callback';
import { canFetchGitStatus, isUnconfirmedThread, runsInSandbox } from '@/lib/thread-variant';

import { useDataLayer, useDataQuery } from '../hooks';
import { liveQueryKey } from '../live-query-key';
import { useThreadRowField } from '../threads/hooks';
import { readThreadRow } from '../threads/read';
import { getThreadsData } from '../threads/store';
import { ensureStatusForThreads, fetchForProject, fetchForThread } from './actions';
import { viewRepositoryKey } from './ask';
import {
  readCheckoutChanges,
  type Checkout,
  type CheckoutChanges,
  type CheckoutsView,
} from './checkouts';
import { hasNoGitState, joinStatus, threadStatus, type ProjectGitStatus } from './entries';
import { subscribeFilesChanged } from './files-changed';
import {
  comparisonKey,
  isAskedWithProject,
  projectComparisonKey,
  threadCheckoutKey,
  type GitThread,
} from './keys';
import { readThreadGitStatus } from './read';
import {
  clearGitStatusScope,
  declareProjectRoot,
  setGitStatusScope,
  type GitStatusScope,
} from './scopes';
import { stashesQuery, type StashEntry } from './stashes';
import { getGitData } from './store';

/**
 * React reads of the Git state (live queries over the entries of `store.ts`).
 *
 * A read DECLARES what it shows: the hook registers its threads as this view's
 * scope, asks for the ones that have no status yet, and drops the registration
 * on unmount. The request of a project covers exactly what mounted views
 * declared (`fetchForProject`), so a view cannot show a status nothing asked
 * for, and nothing is asked that no view shows.
 *
 * - `useGitStatuses(threads)`: a list or a column, by thread id.
 * - `useGitStatusForThread(thread)`: one row or card.
 * - `useOpenThreadGitStatus(threadId)`: the open thread, by its id.
 * - `useGitStatusLookup(wholeProjects)`: any thread's status, for filters and
 *   counts; names the projects it needs whole.
 * - `useProjectGitStatus(projectId)`: a project's own folder.
 * - `useCheckoutChanges(view, checkouts)`: every checkout of a repository.
 * - `useStashes(view, shown)`: the stashes of a repository.
 * - `useFilesChanged(view, onChange)`: an action changed the files it shows.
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
function threadsScopeKey(threads: readonly GitThread[], viewerId: string | null) {
  const byProject = new Map<string, string[]>();
  for (const thread of threads) {
    if (!thread.projectId || runsInSandbox(thread) || hasNoGitState(thread, viewerId)) continue;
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
/** The scope key of a view that shows no thread. */
const NOTHING_SHOWN = '[]';

/**
 * A view that comes back after it was hidden asks again for its projects:
 * nobody asked for what changed meanwhile. An answer still fresh is reused.
 */
function useAskOnReturn(scopeKey: string): void {
  const wasHidden = useRef(false);
  const shown = scopeKey !== NOTHING_SHOWN;
  const comeBack = useStableCallback(() => {
    if (!wasHidden.current) return;
    for (const [projectId] of JSON.parse(scopeKey)) void fetchForProject(projectId);
  });
  useEffect(() => {
    if (!shown) return undefined;
    comeBack();
    return () => {
      wasHidden.current = true;
    };
  }, [shown, comeBack]);
}

/** Declare `threads` as shown by this view, and ask for the ones without a status. */
function useDeclaredThreads(threads: readonly Thread[]): void {
  const layer = useDataLayer();
  // Registered before the request below is built, so it covers them.
  const scopeKey = threadsScopeKey(threads, layer.userId);
  useDeclaredScope(scopeKey);
  useAskOnReturn(scopeKey);
  useEffect(() => {
    ensureStatusForThreads(threads, layer);
  }, [threads, layer]);
}

/** A thread's status, `undefined` until it is known. A new function whenever an entry changes. */
export type GitStatusLookup = (thread: GitThread) => GitStatusInfo | undefined;

/**
 * Any thread's status, for views that filter or count by git state.
 * `wholeProjects` are the projects whose every thread this view needs (none:
 * it reads what other views asked for).
 */
export function useGitStatusLookup(wholeProjects: readonly string[]): GitStatusLookup {
  useDeclaredScope(JSON.stringify([...wholeProjects].sort().map((id) => [id, 'all'])));
  return useStatusLookup();
}

function useStatusLookup(): GitStatusLookup {
  const layer = useDataLayer();
  const { checkouts, comparisons } = getGitData(layer);
  const { data: checkoutRows } = useLiveQuery({
    queryKey: liveQueryKey('git:useStatusLookup', checkouts.collection),
    query: (q) => q.from({ c: checkouts.collection }),
  });
  const { data: comparisonRows } = useLiveQuery({
    queryKey: liveQueryKey('git:useStatusLookup', comparisons.collection),
    query: (q) => q.from({ c: comparisons.collection }),
  });
  return useMemo(() => {
    const checkoutByKey = new Map((checkoutRows ?? []).map((row) => [row.id, row]));
    const comparisonByKey = new Map((comparisonRows ?? []).map((row) => [row.id, row]));
    return (thread) =>
      threadStatus(thread, layer.userId, {
        checkout: (key) => checkoutByKey.get(key),
        comparison: (key) => comparisonByKey.get(key),
      });
  }, [checkoutRows, comparisonRows, layer]);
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
  const statusOf = useStatusLookup();
  // Fingerprint these threads and their statuses, so a change to an unrelated
  // thread's status, or a new array of the same threads (a virtual list builds
  // one per render), keeps the returned object stable.
  const { fingerprint, statuses } = useMemo(() => {
    const entries = threads.map((thread) => [thread.id, statusOf(thread)] as const);
    const known = entries.flatMap(([id, status]) => (status ? [[id, status] as const] : []));
    return { fingerprint: JSON.stringify(entries), statuses: Object.fromEntries(known) };
  }, [statusOf, threads]);

  // Hand out a new object only when the fingerprint changes; otherwise callers
  // keep the one they already have.
  const [stable, setStable] = useState({ fingerprint, statuses });
  if (stable.fingerprint === fingerprint) return stable.statuses;
  setStable({ fingerprint, statuses });
  return statuses;
}

/** The two entries behind one status, by their keys. */
function useEntries(checkoutKey: string, comparison: string) {
  const { checkouts, comparisons } = getGitData(useDataLayer());
  const { data: checkoutRows } = useLiveQuery({
    queryKey: liveQueryKey('git:useEntries', checkouts.collection, checkoutKey),
    query: (q) => q.from({ c: checkouts.collection }).where(({ c }) => eq(c.id, checkoutKey)),
  });
  const { data: comparisonRows } = useLiveQuery({
    queryKey: liveQueryKey('git:useEntries', comparisons.collection, comparison),
    query: (q) => q.from({ c: comparisons.collection }).where(({ c }) => eq(c.id, comparison)),
  });
  return { checkout: checkoutRows?.[0], comparison: comparisonRows?.[0] };
}

function useThreadStatus(thread: GitThread | undefined): GitStatusInfo | undefined {
  const { userId } = useDataLayer();
  const { checkout, comparison } = useEntries(
    (thread && threadCheckoutKey(thread, userId)) ?? '',
    thread ? comparisonKey(thread, userId) : '',
  );
  return useMemo(
    () =>
      thread &&
      threadStatus(thread, userId, { checkout: () => checkout, comparison: () => comparison }),
    [thread, userId, checkout, comparison],
  );
}

/** The status of the thread one row or card shows. */
export function useGitStatusForThread(thread: Thread | undefined): GitStatusInfo | undefined {
  useDeclaredThreads(useMemo(() => (thread ? [thread] : NO_THREADS), [thread]));
  return useThreadStatus(thread);
}

/** The fields of a row its Git state depends on, as text: equal until one of them changes. */
function gitThreadText(thread: Thread | undefined): string {
  if (!thread) return '';
  const { id, projectId, mode, branch, baseBranch, worktreePath, runtime, status } = thread;
  const place = { id, projectId, mode, branch, baseBranch, worktreePath, runtime, status };
  const { userId, archived } = thread;
  // A scratch thread has no Git state, so its place is never read.
  return canFetchGitStatus(thread) ? JSON.stringify({ ...place, userId, archived }) : '';
}

/**
 * Git status of the open thread, by its id. While it is mounted the thread is
 * asked for with its project's others. One that needs a request of its own (a
 * sandbox's, another user's) is asked for by the thread view
 * (`fetchForThread`): a read must not wake a stopped sandbox.
 */
export function useOpenThreadGitStatus(threadId: string | undefined): GitStatusInfo | undefined {
  const layer = useDataLayer();
  const text = useThreadRowField(threadId, gitThreadText);
  // SAFETY: the text is a GitThread written by `gitThreadText`.
  const thread = useMemo(() => (text ? (JSON.parse(text) as GitThread) : undefined), [text]);
  const declared = thread && isAskedWithProject(thread, layer.userId) ? thread : undefined;
  useDeclaredScope(threadsScopeKey(declared ? [declared] : NO_THREADS, layer.userId));
  const id = declared?.id;
  useEffect(() => {
    if (id && !readThreadGitStatus(id, layer)) void fetchForThread(id, false, layer);
  }, [id, layer]);
  return useThreadStatus(thread);
}

/**
 * Ask for the status of the thread a view has open, once its row is here. One
 * being created is unknown to the server until it is confirmed.
 */
export function useAskOpenThread(threadId: string | null | undefined): void {
  const layer = useDataLayer();
  const known = useThreadRowField(threadId, (row) => !!row && !isUnconfirmedThread(row));
  useEffect(() => {
    if (threadId && known) void fetchForThread(threadId, false, layer);
  }, [threadId, known, layer]);
}

/** Git status of a project's own folder. */
export function useProjectGitStatus(
  projectId: string | null | undefined,
): ProjectGitStatus | undefined {
  const layer = useDataLayer();
  const id = projectId ?? '';
  useEffect(() => (id ? declareProjectRoot(id, layer) : undefined), [id, layer]);
  const { checkout, comparison } = useEntries(rootCheckoutKey(id), projectComparisonKey(id));
  return useMemo(() => comparison && joinStatus(comparison, checkout), [checkout, comparison]);
}

/**
 * The uncommitted changes of a repository's checkouts (`checkouts.ts`), and the
 * ones the caller must ask for (`fetchCheckoutStats`). While `enabled`, the
 * threads it reads count as shown, so their status is kept fresh. The same
 * object until something in it changes: every commit row of the graph is
 * memoized on what is made of it.
 */
export function useCheckoutChanges(
  { threadId, projectModeId }: CheckoutsView,
  checkouts: readonly Checkout[],
  enabled: boolean,
): CheckoutChanges {
  const layer = useDataLayer();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const subscriptions = [
        getGitData(layer).checkouts.collection.subscribeChanges(onChange),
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
      ? JSON.stringify(readCheckoutChanges({ threadId, projectModeId }, checkouts, layer))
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

const NO_STASHES: StashEntry[] = [];

/** The repository's stashes, asked for while `shown`; otherwise the last ones read. */
export function useStashes(view: CheckoutsView, shown: boolean) {
  const layer = useDataLayer();
  const hasView = !!view.threadId || !!view.projectModeId;
  // Followed, not computed while rendering: the view may open before the
  // thread's row, which says whose repository it is.
  const repository = useThreadRowField(view.threadId, () => viewRepositoryKey(view, layer));
  const { data, isFetching } = useDataQuery({
    ...stashesQuery(view, repository),
    enabled: shown && hasView,
  });
  return { entries: data ?? NO_STASHES, loading: isFetching };
}

/** Call `onChange` when an action made in funny changed the files of the checkout. */
export function useFilesChanged(
  threadId: string | undefined,
  projectModeId: string | null,
  onChange: () => void,
): void {
  const notify = useStableCallback(onChange);
  useEffect(
    () => subscribeFilesChanged({ threadId, projectModeId }, notify),
    [threadId, projectModeId, notify],
  );
}
