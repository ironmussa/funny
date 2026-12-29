import type { TFunction } from 'i18next';
import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { useTranslation } from 'react-i18next';

import {
  FILTER_MAX_SCAN,
  type GraphEntry,
  MAX_PAGE_SIZE,
  PAGE_SIZE,
} from '@/components/commit-graph/graph-entry';
import { DEFAULT_GRAPH_BRANCH_SCOPE } from '@/components/commit-graph/HistoryFilters';
import type { GraphFilters } from '@/components/commit-graph/use-graph-filters';
import { toast } from '@/components/ui/toast';
import { askGraphLog, historyMayHaveChanged } from '@/data/git/history';
import { useGitHistoryAutoRefresh } from '@/hooks/use-git-history-auto-refresh';
import { useGitSafetyPoll } from '@/hooks/use-git-safety-poll';
import { useStableCallback } from '@/hooks/use-stable-callback';
import {
  DEFAULT_GRAPH_REF_FILTER,
  type GraphBranchScope,
  type GraphFocusInfo,
  type GraphFocusQuery,
  type GraphRefFilter,
} from '@/lib/api/git';
import { createClientLogger } from '@/lib/client-logger';
import {
  keepUnchangedEntries,
  keepUnchangedHashes,
  mergeLogEntriesByHash,
  uniqueLogEntriesByHash,
} from '@/lib/git-log-merge';
import { metric } from '@/lib/telemetry';
import { withCleanup } from '@/lib/while-pending';

const log = createClientLogger('commit-graph');

/** The branch the graph is focused on, what the server resolved it to, and how to change it. */
export interface GraphFocusControls {
  query: GraphFocusQuery | null;
  info: GraphFocusInfo | null;
  change: (focus: GraphFocusQuery | null) => void;
  /** Focus on a branch, keeping whether pending branches are included. */
  focusBranch: (branch: string) => void;
}

/** Which refs the graph walks (local, remote, which remotes), and the repository's remotes. */
export interface GraphRefControls {
  filter: GraphRefFilter;
  change: (filter: GraphRefFilter) => void;
  /** The repository's remotes, from the last first page. */
  remotes: string[];
}

type GraphLogPage = { entries: GraphEntry[]; hasMore: boolean };
interface GraphLogResponse {
  entries: GraphEntry[];
  hasMore: boolean;
  unpushedHashes: string[];
  unpulledHashes?: string[];
  focus?: GraphFocusInfo | null;
  remotes?: string[];
  followed?: boolean;
}

/** The refs and setters a loaded page is written into. */
interface GraphLogPageSink {
  entriesRef: RefObject<GraphEntry[]>;
  loadedLogSkipRef: RefObject<number>;
  hasMoreRef: RefObject<boolean>;
  unfollowedRef: RefObject<boolean>;
  setEntries: Dispatch<SetStateAction<GraphEntry[]>>;
  setHasMore: Dispatch<SetStateAction<boolean>>;
  setUnpushed: Dispatch<SetStateAction<Set<string>>>;
  setUnpulled: Dispatch<SetStateAction<Set<string>>>;
  setLogErrorMessage: Dispatch<SetStateAction<string | null>>;
  setFocusInfo: Dispatch<SetStateAction<GraphFocusInfo | null>>;
  setRemotes: Dispatch<SetStateAction<string[]>>;
}

/** Write a loaded page into the hook's state: replace on a first page, merge when appending. */
function applyGraphLogPage(
  sink: GraphLogPageSink,
  page: GraphLogResponse,
  skip: number,
  append: boolean,
): GraphLogPage {
  const { entries: next, hasMore: more, unpushedHashes, unpulledHashes = [] } = page;
  sink.loadedLogSkipRef.current = append ? skip + next.length : next.length;
  const merged = append
    ? mergeLogEntriesByHash(sink.entriesRef.current, next)
    : keepUnchangedEntries(sink.entriesRef.current, uniqueLogEntriesByHash(next));
  sink.entriesRef.current = merged;
  sink.hasMoreRef.current = more;
  if (!append) sink.unfollowedRef.current = page.followed === false;
  // Laying out and rendering a page takes 60-80 ms: a transition, so it does
  // not hold a click or the conversation loading beside the graph.
  startTransition(() => {
    sink.setLogErrorMessage(null);
    sink.setEntries(merged);
    sink.setHasMore(more);
    sink.setUnpushed((prev) => mergeHashes(prev, unpushedHashes, append));
    sink.setUnpulled((prev) => mergeHashes(prev, unpulledHashes, append));
    if (append) return;
    const focus = page.focus ?? null;
    sink.setFocusInfo((prev) => (JSON.stringify(prev) === JSON.stringify(focus) ? prev : focus));
    sink.setRemotes((prev) => (sameList(prev, page.remotes ?? []) ? prev : (page.remotes ?? [])));
  });
  return { entries: merged, hasMore: more };
}

/**
 * How many commits a load from the top asks for: the ones already loaded, in one
 * request. With the first page only, a list scrolled further down lost its end,
 * which came into view and asked for the next page again.
 */
function reloadLimit(loaded: number): number {
  return Math.min(Math.max(loaded, PAGE_SIZE), MAX_PAGE_SIZE);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function mergeHashes(prev: Set<string>, hashes: string[], append: boolean): Set<string> {
  return keepUnchangedHashes(prev, append ? new Set([...prev, ...hashes]) : new Set(hashes));
}

/** Show a failed load (an aborted request is not a failure). */
function reportGraphLogFailure(
  message: string,
  t: TFunction,
  setLogErrorMessage: (message: string) => void,
) {
  if (message === 'Request aborted') return;
  log.warn('graph-log load failed', { error: message });
  setLogErrorMessage(message);
  toast.error(
    t('review.logFailed', {
      message,
      defaultValue: `Failed to load log: ${message}`,
    }),
  );
}

/**
 * Keep paging while a filter wants more history, until the log ends, a page
 * adds nothing, or FILTER_MAX_SCAN commits are loaded.
 */
async function pageWhileFiltering(
  loadLog: (skip: number, append: boolean) => Promise<GraphLogPage | null>,
  wantsFilteredHistory: () => boolean,
  hasMoreRef: RefObject<boolean>,
  loadedLogSkipRef: RefObject<number>,
) {
  let nextSkip = loadedLogSkipRef.current;
  while (wantsFilteredHistory() && hasMoreRef.current && nextSkip < FILTER_MAX_SCAN) {
    const result = await loadLog(nextSkip, true);
    if (!result?.hasMore) return;
    if (loadedLogSkipRef.current <= nextSkip) return;
    nextSkip = loadedLogSkipRef.current;
  }
}

interface UseCommitGraphLogOptions {
  visible: boolean | undefined;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  /** Project of the thread (or project mode) — part of the context key. */
  contextProjectId: string | null | undefined;
  /** The repository the log is read from (`graphRepositoryKey`). */
  repositoryKey: string;
  filters: GraphFilters;
  /**
   * Called when the context changes, to drop state that belongs to the old one.
   * `keepsHistory`: the new one shows the same history until its own loads.
   */
  onContextReset: (keepsHistory: boolean) => void;
}

/** Whether a page is being fetched or the last one failed, and the request's guards. */
function useGraphLogRequestState() {
  const [logLoading, setLogLoading] = useState(false);
  /** The request in flight, or the last one, adds a page (not a first load or a refresh). */
  const [logAppending, setLogAppending] = useState(false);
  const [logErrorMessage, setLogErrorMessage] = useState<string | null>(null);
  const loadingRef = useRef(false);
  const loadedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  /** Abort the request in flight and forget that anything was loaded. */
  const resetRequest = () => {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    loadingRef.current = false;
    loadedRef.current = false;
    setLogErrorMessage(null);
  };
  return {
    resetRequest,
    logLoading,
    setLogLoading,
    logAppending,
    setLogAppending,
    logErrorMessage,
    setLogErrorMessage,
    loadingRef,
    loadedRef,
    abortRef,
  };
}

const NO_ENTRIES: GraphEntry[] = [];

/** The loaded pages: the commits, what is not pushed / pulled, and the sink a new page is written into. */
function useGraphLogPages(setLogErrorMessage: Dispatch<SetStateAction<string | null>>) {
  const [entries, setEntries] = useState<GraphEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const hasMoreRef = useRef(false);
  const [focusInfo, setFocusInfo] = useState<GraphFocusInfo | null>(null);
  // The repository's remotes. Not dropped with the pages: changing the remote
  // filter reloads the log, and its menu keeps its choices meanwhile.
  const [remotes, setRemotes] = useState<string[]>([]);
  const [unpushed, setUnpushed] = useState<Set<string>>(new Set());
  const [unpulled, setUnpulled] = useState<Set<string>>(new Set());
  // Synchronous mirror of the loaded entries so the background pager can append
  // without a stale closure over React state.
  const entriesRef = useRef<GraphEntry[]>([]);
  const loadedLogSkipRef = useRef(0);
  /** The runner said it cannot tell when the repository changes. */
  const unfollowedRef = useRef(false);
  // Refs and state setters are stable, so the sink is built once.
  const pageSink = useMemo<GraphLogPageSink>(
    () => ({
      entriesRef,
      loadedLogSkipRef,
      hasMoreRef,
      unfollowedRef,
      setEntries,
      setHasMore,
      setUnpushed,
      setUnpulled,
      setLogErrorMessage,
      setFocusInfo,
      setRemotes,
    }),
    [setLogErrorMessage],
  );
  /** Drop every loaded page. */
  const resetPages = () => {
    entriesRef.current = [];
    loadedLogSkipRef.current = 0;
    setEntries([]);
    hasMoreRef.current = false;
    setHasMore(false);
    setUnpushed(new Set());
    setUnpulled(new Set());
    setFocusInfo(null);
  };
  return {
    resetPages,
    entries,
    hasMore,
    hasMoreRef,
    focusInfo,
    remotes,
    unpushed,
    unpulled,
    loadedLogSkipRef,
    unfollowedRef,
    pageSink,
  };
}

/** The log's state, the refs the loaders read synchronously, and the sink a loaded page is written into. */
function useGraphLogState() {
  const request = useGraphLogRequestState();
  const pages = useGraphLogPages(request.setLogErrorMessage);
  const [branchScope, setBranchScope] = useState<GraphBranchScope>(DEFAULT_GRAPH_BRANCH_SCOPE);
  const [focus, setFocus] = useState<GraphFocusQuery | null>(null);
  const [refFilter, setRefFilter] = useState<GraphRefFilter>(DEFAULT_GRAPH_REF_FILTER);
  return {
    ...request,
    ...pages,
    branchScope,
    setBranchScope,
    focus,
    setFocus,
    refFilter,
    setRefFilter,
  };
}

type GraphLogState = ReturnType<typeof useGraphLogState>;
type LoadGraphLog = (skip?: number, append?: boolean) => Promise<GraphLogPage | null>;

/** Identifies which commits the log walks, whoever asks: the scope, the focus and the refs. */
function graphWalkKey(
  branchScope: GraphBranchScope,
  focus: GraphFocusQuery | null,
  refFilter: GraphRefFilter,
): string {
  const focusKey = focus ? `${focus.branch}:${focus.includePending}` : '';
  const refsKey = `${refFilter.side}:${refFilter.remotes.join(',')}`;
  return `${branchScope}::${focusKey}::${refsKey}`;
}

/** Identifies what the log shows: the thread or project, and the commits it walks. */
function graphContextKey(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  contextProjectId: string | null | undefined,
  walkKey: string,
): string {
  return `${effectiveThreadId || projectModeId || ''}::${
    contextProjectId ?? projectModeId ?? ''
  }::${walkKey}`;
}

/**
 * Pages in more history while a filter is active: when the search query is
 * typed, and after initial loads, refreshes and pages already in flight.
 */
function useFilteredHistoryPaging(
  state: Pick<
    GraphLogState,
    'hasMoreRef' | 'loadingRef' | 'loadedLogSkipRef' | 'logLoading' | 'logErrorMessage'
  >,
  loadLog: LoadGraphLog,
  filters: GraphFilters,
  visible: boolean | undefined,
) {
  const { hasMoreRef, loadingRef, loadedLogSkipRef, logLoading, logErrorMessage } = state;
  const { wantsFilteredHistory, setSearchQuery } = filters;
  const loadFilteredHistory = useCallback(async () => {
    if (!hasMoreRef.current || loadingRef.current) return;
    await pageWhileFiltering(loadLog, wantsFilteredHistory, hasMoreRef, loadedLogSkipRef);
  }, [loadLog, wantsFilteredHistory, loadingRef, hasMoreRef, loadedLogSkipRef]);

  const updateSearchQuery = useCallback(
    (nextQuery: string) => {
      setSearchQuery(nextQuery);
      if (nextQuery.trim().length > 0) {
        void loadFilteredHistory();
      }
    },
    [loadFilteredHistory, setSearchQuery],
  );

  // Resume filtering after initial loads, refreshes, and pages already in flight.
  useEffect(() => {
    if (visible && !logLoading && !logErrorMessage) void loadFilteredHistory();
  }, [
    visible,
    logLoading,
    logErrorMessage,
    filters.searchQuery,
    filters.syncFilter,
    filters.authors,
    loadFilteredHistory,
  ]);

  return updateSearchQuery;
}

/**
 * Keeps the graph in sync with new commits and refs. When the runner cannot
 * tell us a ref moved, ask, together with the status: only while one reload
 * brings back every commit loaded, since it drops the ones past that.
 */
function useFreshHistory(
  { logLoading, unfollowedRef, loadedLogSkipRef }: GraphLogState,
  reloadLog: () => Promise<GraphLogPage | null>,
  view: Pick<
    UseCommitGraphLogOptions,
    'effectiveThreadId' | 'projectModeId' | 'visible' | 'hasGitContext'
  > & { contextKey: string },
): void {
  const { effectiveThreadId, projectModeId, contextKey, visible, hasGitContext } = view;
  const invalidateHistory = useGitHistoryAutoRefresh({
    effectiveThreadId,
    projectModeId,
    contextKey,
    visible,
    enabled: hasGitContext,
    busy: logLoading,
    refresh: reloadLog,
  });
  const pollUnfollowed = useCallback(() => {
    if (unfollowedRef.current && loadedLogSkipRef.current <= MAX_PAGE_SIZE) invalidateHistory();
  }, [invalidateHistory, unfollowedRef, loadedLogSkipRef]);
  useGitSafetyPoll(effectiveThreadId, projectModeId, !!visible && hasGitContext, pollUnfollowed);
}

/**
 * Loads the first page: again on every context change (thread / project,
 * branch scope, focus), after dropping what belonged to the old context, and
 * on first reveal if the tab mounted while hidden.
 */
function useGraphLogContextLoad({
  gitContextKey,
  canLoad,
  hasLoaded,
  loadFirstPage,
  resetContext,
}: {
  gitContextKey: string;
  /** The tab is visible and has a thread or project to read. */
  canLoad: boolean | undefined;
  hasLoaded: () => boolean;
  loadFirstPage: () => void;
  /** Drops the state that belongs to the old context. */
  resetContext: () => void;
}) {
  // (Re)load whenever the context (thread/project or all-branches toggle) changes.
  const resetOnContextChange = useStableCallback(() => {
    resetContext();
    if (canLoad) loadFirstPage();
  });
  useEffect(() => {
    resetOnContextChange();
  }, [gitContextKey, resetOnContextChange]);

  // Load on first reveal if the tab mounted while hidden.
  useEffect(() => {
    // eslint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- first reveal intentionally triggers the initial graph fetch once.
    if (canLoad && !hasLoaded()) loadFirstPage();
  }, [canLoad, hasLoaded, loadFirstPage]);
}

/**
 * The graph's paged `git log` for the current thread / project and branch
 * scope: loads the first page on reveal and on every context change, pages in
 * more on demand, and keeps paging in the background while a filter is active
 * (up to FILTER_MAX_SCAN commits).
 */
export function useCommitGraphLog({
  visible,
  hasGitContext,
  effectiveThreadId,
  projectModeId,
  contextProjectId,
  repositoryKey,
  filters,
  onContextReset,
}: UseCommitGraphLogOptions) {
  const { t } = useTranslation();
  const state = useGraphLogState();
  const {
    entries,
    logLoading,
    setLogLoading,
    logAppending,
    setLogAppending,
    logErrorMessage,
    setLogErrorMessage,
    hasMore,
    branchScope,
    setBranchScope,
    focus,
    setFocus,
    focusInfo,
    refFilter,
    setRefFilter,
    remotes,
    unpushed,
    unpulled,
    loadingRef,
    loadedRef,
    abortRef,
    loadedLogSkipRef,
    pageSink,
  } = state;

  const walkKey = graphWalkKey(branchScope, focus, refFilter);
  const gitContextKey = graphContextKey(
    effectiveThreadId,
    projectModeId,
    contextProjectId,
    walkKey,
  );

  const loadLog = useCallback(
    async (skip = 0, append = false): Promise<GraphLogPage | null> => {
      if (!hasGitContext || loadingRef.current) return null;
      loadingRef.current = true;
      setLogLoading(true);
      setLogAppending(append);
      if (!append) setLogErrorMessage(null);
      const started = performance.now();
      const signal = abortRef.current?.signal;
      return withCleanup(
        async () => {
          const result = await askGraphLog(
            { threadId: effectiveThreadId, projectModeId },
            { branchScope, focus, refFilter },
            { limit: append ? PAGE_SIZE : reloadLimit(loadedLogSkipRef.current), skip },
            signal,
          );
          if (signal?.aborted) return null;
          if (result.isErr()) {
            reportGraphLogFailure(result.error.message, t, setLogErrorMessage);
            return null;
          }
          const out = applyGraphLogPage(pageSink, result.value, skip, append);
          metric('git.graph_log.loaded', performance.now() - started, {
            unit: 'ms',
            attributes: { count: String(result.value.entries.length), append: String(append) },
          });
          return out;
        },
        () => {
          // With the page it ends: done before the page shows, the graph would
          // say there are no commits.
          startTransition(() => setLogLoading(false));
          loadingRef.current = false;
        },
      );
    },
    [
      hasGitContext,
      effectiveThreadId,
      projectModeId,
      branchScope,
      focus,
      refFilter,
      t,
      pageSink,
      loadingRef,
      loadedLogSkipRef,
      abortRef,
      setLogLoading,
      setLogAppending,
      setLogErrorMessage,
    ],
  );

  const loadMore = useCallback(() => {
    if (!hasMore || loadingRef.current) return;
    loadLog(loadedLogSkipRef.current, true);
  }, [hasMore, loadLog, loadingRef, loadedLogSkipRef]);

  /** Read the loaded commits again because a commit or a ref may have moved. */
  const reloadLog = useCallback(() => {
    historyMayHaveChanged({ threadId: effectiveThreadId, projectModeId });
    return loadLog(0, false);
  }, [loadLog, effectiveThreadId, projectModeId]);

  useFreshHistory(state, reloadLog, {
    effectiveThreadId,
    projectModeId,
    contextKey: gitContextKey,
    visible,
    hasGitContext,
  });

  const updateSearchQuery = useFilteredHistoryPaging(state, loadLog, filters, visible);

  // Focusing from a commit row keeps whether pending branches were included.
  const focusBranch = useCallback(
    (branch: string) =>
      setFocus((prev) => ({ branch, includePending: prev?.includePending ?? false })),
    [setFocus],
  );

  const focusControls = useMemo<GraphFocusControls>(
    () => ({ query: focus, info: focusInfo, change: setFocus, focusBranch }),
    [focus, focusInfo, setFocus, focusBranch],
  );

  const refControls = useMemo<GraphRefControls>(
    () => ({ filter: refFilter, change: setRefFilter, remotes }),
    [refFilter, setRefFilter, remotes],
  );

  const loadFirstPage = useCallback(() => {
    loadedRef.current = true;
    void loadLog(0, false);
  }, [loadLog, loadedRef]);
  const refreshLog = useCallback(() => {
    loadedRef.current = true;
    void reloadLog();
  }, [reloadLog, loadedRef]);

  const hasLoaded = useCallback(() => loadedRef.current, [loadedRef]);
  const { resetFilters } = filters;
  // What the loaded pages are of. Another thread of the same repository walks
  // the same commits, but for where its HEAD is: they stay until its own page
  // replaces what differs. Dropping them drew the whole graph twice per switch.
  const pagesOfRef = useRef<string | null>(null);
  // The pages are dropped in an effect, so the first render of another
  // repository still holds the commits of the one before. They are not shown:
  // its links and avatars would be asked for in the wrong repository.
  const [pagesRepository, setPagesRepository] = useState(repositoryKey);
  const ownsPages = pagesRepository === repositoryKey;
  const canLoad = visible && hasGitContext;
  useGraphLogContextLoad({
    gitContextKey,
    canLoad,
    hasLoaded,
    loadFirstPage,
    resetContext: () => {
      const pagesOf = `${repositoryKey}::${walkKey}`;
      const keepsHistory = !!canLoad && pagesOfRef.current === pagesOf;
      pagesOfRef.current = pagesOf;
      state.resetRequest();
      if (!keepsHistory) state.resetPages();
      setPagesRepository(repositoryKey);
      onContextReset(keepsHistory);
      // Drop the filter query — it belongs to the old context.
      resetFilters();
    },
  });

  return {
    entries: ownsPages ? entries : NO_ENTRIES,
    logLoading: logLoading || (!ownsPages && !!canLoad),
    /** The next page is loading. */
    loadingMore: logLoading && logAppending,
    logErrorMessage,
    hasMore,
    branchScope,
    setBranchScope,
    focus: focusControls,
    refs: refControls,
    unpushed,
    unpulled,
    gitContextKey,
    loadMore,
    refreshLog,
    updateSearchQuery,
  };
}
