import type { TFunction } from 'i18next';
import {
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

import { FILTER_MAX_SCAN, type GraphEntry, PAGE_SIZE } from '@/components/commit-graph/graph-entry';
import { DEFAULT_GRAPH_BRANCH_SCOPE } from '@/components/commit-graph/HistoryFilters';
import type { GraphFilters } from '@/components/commit-graph/use-graph-filters';
import { toast } from '@/components/ui/toast';
import { useGitHistoryAutoRefresh } from '@/hooks/use-git-history-auto-refresh';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { api } from '@/lib/api';
import type { GraphBranchScope, GraphFocusInfo, GraphFocusQuery } from '@/lib/api/git';
import { createClientLogger } from '@/lib/client-logger';
import { mergeLogEntriesByHash, uniqueLogEntriesByHash } from '@/lib/git-log-merge';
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

type GraphLogPage = { entries: GraphEntry[]; hasMore: boolean };
interface GraphLogResponse {
  entries: GraphEntry[];
  hasMore: boolean;
  unpushedHashes: string[];
  unpulledHashes?: string[];
  focus?: GraphFocusInfo | null;
}

/** The refs and setters a loaded page is written into. */
interface GraphLogPageSink {
  entriesRef: RefObject<GraphEntry[]>;
  loadedLogSkipRef: RefObject<number>;
  hasMoreRef: RefObject<boolean>;
  setEntries: Dispatch<SetStateAction<GraphEntry[]>>;
  setHasMore: Dispatch<SetStateAction<boolean>>;
  setUnpushed: Dispatch<SetStateAction<Set<string>>>;
  setUnpulled: Dispatch<SetStateAction<Set<string>>>;
  setLogErrorMessage: Dispatch<SetStateAction<string | null>>;
  setFocusInfo: Dispatch<SetStateAction<GraphFocusInfo | null>>;
}

/** One page of the thread's graph log, or the project's when there is no thread. */
function fetchGraphLogPage(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  branchScope: GraphBranchScope,
  focus: GraphFocusQuery | null,
  skip: number,
  signal: AbortSignal | undefined,
) {
  return effectiveThreadId
    ? api.getGitGraphLog(effectiveThreadId, PAGE_SIZE, branchScope, skip, signal, focus)
    : api.projectGitGraphLog(projectModeId!, PAGE_SIZE, branchScope, skip, signal, focus);
}

/** Write a loaded page into the hook's state: replace on a first page, merge when appending. */
function applyGraphLogPage(
  sink: GraphLogPageSink,
  page: GraphLogResponse,
  skip: number,
  append: boolean,
): GraphLogPage {
  const { entries: next, hasMore: more, unpushedHashes, unpulledHashes = [] } = page;
  sink.setLogErrorMessage(null);
  sink.loadedLogSkipRef.current = append ? skip + next.length : next.length;
  const merged = append
    ? mergeLogEntriesByHash(sink.entriesRef.current, next)
    : uniqueLogEntriesByHash(next);
  sink.entriesRef.current = merged;
  sink.setEntries(merged);
  sink.hasMoreRef.current = more;
  sink.setHasMore(more);
  sink.setUnpushed((prev) => mergeHashes(prev, unpushedHashes, append));
  sink.setUnpulled((prev) => mergeHashes(prev, unpulledHashes, append));
  if (!append) sink.setFocusInfo(page.focus ?? null);
  return { entries: merged, hasMore: more };
}

function mergeHashes(prev: Set<string>, hashes: string[], append: boolean): Set<string> {
  return append ? new Set([...prev, ...hashes]) : new Set(hashes);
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
  filters: GraphFilters;
  /** Called when the context changes, to drop state that belongs to the old one. */
  onContextReset: () => void;
}

/** Whether a page is being fetched or the last one failed, and the request's guards. */
function useGraphLogRequestState() {
  const [logLoading, setLogLoading] = useState(false);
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
    logErrorMessage,
    setLogErrorMessage,
    loadingRef,
    loadedRef,
    abortRef,
  };
}

/** The loaded pages: the commits, what is not pushed / pulled, and the sink a new page is written into. */
function useGraphLogPages(setLogErrorMessage: Dispatch<SetStateAction<string | null>>) {
  const [entries, setEntries] = useState<GraphEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const hasMoreRef = useRef(false);
  const [focusInfo, setFocusInfo] = useState<GraphFocusInfo | null>(null);
  const [unpushed, setUnpushed] = useState<Set<string>>(new Set());
  const [unpulled, setUnpulled] = useState<Set<string>>(new Set());
  // Synchronous mirror of the loaded entries so the background pager can append
  // without a stale closure over React state.
  const entriesRef = useRef<GraphEntry[]>([]);
  const loadedLogSkipRef = useRef(0);
  // Refs and state setters are stable, so the sink is built once.
  const pageSink = useMemo<GraphLogPageSink>(
    () => ({
      entriesRef,
      loadedLogSkipRef,
      hasMoreRef,
      setEntries,
      setHasMore,
      setUnpushed,
      setUnpulled,
      setLogErrorMessage,
      setFocusInfo,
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
    unpushed,
    unpulled,
    loadedLogSkipRef,
    pageSink,
  };
}

/** The log's state, the refs the loaders read synchronously, and the sink a loaded page is written into. */
function useGraphLogState() {
  const request = useGraphLogRequestState();
  const pages = useGraphLogPages(request.setLogErrorMessage);
  const [branchScope, setBranchScope] = useState<GraphBranchScope>(DEFAULT_GRAPH_BRANCH_SCOPE);
  const [focus, setFocus] = useState<GraphFocusQuery | null>(null);
  return { ...request, ...pages, branchScope, setBranchScope, focus, setFocus };
}

type GraphLogState = ReturnType<typeof useGraphLogState>;
type LoadGraphLog = (skip?: number, append?: boolean) => Promise<GraphLogPage | null>;

/** Identifies what the log shows: the thread or project, the branch scope and the focus. */
function graphContextKey(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  contextProjectId: string | null | undefined,
  branchScope: GraphBranchScope,
  focus: GraphFocusQuery | null,
): string {
  const focusKey = focus ? `${focus.branch}:${focus.includePending}` : '';
  return `${effectiveThreadId || projectModeId || ''}::${
    contextProjectId ?? projectModeId ?? ''
  }::${branchScope}::${focusKey}`;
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
  filters,
  onContextReset,
}: UseCommitGraphLogOptions) {
  const { t } = useTranslation();
  const state = useGraphLogState();
  const {
    entries,
    logLoading,
    setLogLoading,
    logErrorMessage,
    setLogErrorMessage,
    hasMore,
    branchScope,
    setBranchScope,
    focus,
    setFocus,
    focusInfo,
    unpushed,
    unpulled,
    loadingRef,
    loadedRef,
    abortRef,
    loadedLogSkipRef,
    pageSink,
  } = state;

  const gitContextKey = graphContextKey(
    effectiveThreadId,
    projectModeId,
    contextProjectId,
    branchScope,
    focus,
  );

  const loadLog = useCallback(
    async (skip = 0, append = false): Promise<GraphLogPage | null> => {
      if (!hasGitContext || loadingRef.current) return null;
      loadingRef.current = true;
      setLogLoading(true);
      if (!append) setLogErrorMessage(null);
      const started = performance.now();
      const signal = abortRef.current?.signal;
      return withCleanup(
        async () => {
          const result = await fetchGraphLogPage(
            effectiveThreadId,
            projectModeId,
            branchScope,
            focus,
            skip,
            signal,
          );
          if (signal?.aborted) return null;
          if (result.isErr()) {
            reportGraphLogFailure(result.error.message, t, setLogErrorMessage);
            return null;
          }
          const out = applyGraphLogPage(pageSink, result.value, skip, append);
          metric('git.graph_log.loaded', performance.now() - started, {
            attributes: { count: String(result.value.entries.length), append: String(append) },
          });
          return out;
        },
        () => {
          setLogLoading(false);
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
      t,
      pageSink,
      loadingRef,
      abortRef,
      setLogLoading,
      setLogErrorMessage,
    ],
  );

  const loadMore = useCallback(() => {
    if (!hasMore || loadingRef.current) return;
    loadLog(loadedLogSkipRef.current, true);
  }, [hasMore, loadLog, loadingRef, loadedLogSkipRef]);

  // Keep the graph in sync with new commits / refs.
  const invalidateHistory = useGitHistoryAutoRefresh({
    effectiveThreadId,
    projectModeId,
    contextKey: gitContextKey,
    visible,
    enabled: hasGitContext,
    busy: logLoading,
    refresh: loadLog,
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

  const refreshLog = useCallback(() => {
    loadedRef.current = true;
    loadLog(0, false);
  }, [loadLog, loadedRef]);

  const hasLoaded = useCallback(() => loadedRef.current, [loadedRef]);
  const { resetFilters } = filters;
  useGraphLogContextLoad({
    gitContextKey,
    canLoad: visible && hasGitContext,
    hasLoaded,
    loadFirstPage: refreshLog,
    resetContext: () => {
      state.resetRequest();
      state.resetPages();
      onContextReset();
      // Drop the filter query — it belongs to the old context.
      resetFilters();
    },
  });

  return {
    entries,
    logLoading,
    logErrorMessage,
    hasMore,
    branchScope,
    setBranchScope,
    focus: focusControls,
    unpushed,
    unpulled,
    gitContextKey,
    loadMore,
    refreshLog,
    invalidateHistory,
    updateSearchQuery,
  };
}
