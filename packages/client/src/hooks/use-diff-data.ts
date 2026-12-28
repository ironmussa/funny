import type { DiffSummaryResponse, FileDiffSummary } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import { fetchForThread, fetchProjectStatus } from '@/data/git/actions';
import { checkoutMayHaveChanged, type GitView } from '@/data/git/ask';
import { askDiffSummary, askFileDiff, recentDiffSummary } from '@/data/git/diffs';
import { useFilesChanged } from '@/data/git/hooks';
import { useAutoRefreshDiff } from '@/hooks/use-auto-refresh-diff';
import { useLoadDiffWhenMissing } from '@/hooks/use-load-diff-when-missing';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { isExpectedDiffLoadError } from '@/lib/diff-load-errors';
import { parseDiffOld, parseDiffNew } from '@/lib/diff-parse';
import { metric } from '@/lib/telemetry';
import { withCleanup } from '@/lib/while-pending';
import { useReviewPaneStore } from '@/stores/review-pane-store';

interface UseDiffDataArgs {
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  selectedFile: string | null;
  expandedFile: string | null;
  reviewPaneOpen: boolean;
  /** Branch known for the current git context; local-thread checkout hydrates async. */
  currentBranch?: string;
  /** ReviewPane owns this state (consumed by many places); we read + write it. */
  summaries: FileDiffSummary[];
  setSummaries: Dispatch<SetStateAction<FileDiffSummary[]>>;
  /** Inner files of expanded submodules — used to resolve composite paths. */
  submoduleExpansions: Map<string, FileDiffSummary[]>;
  /** Refresh sets this to the first file when nothing is selected yet. */
  setSelectedFile: (path: string | null) => void;
  /** Refresh adds new files to the selection (keeps existing). */
  setCheckedFiles: Dispatch<SetStateAction<Set<string>>>;
  /** Git-status dirty count for the same context; used to recover missed refreshes. */
  dirtyFileCount?: number;
  linesAdded?: number;
  linesDeleted?: number;
  /** Git status found the thread's worktree removed: its summary is not asked for. */
  worktreeMissing?: boolean;
  /**
   * True when the parent owns mount and context-change refreshes (e.g.
   * `useReviewState`'s `useResetOnContextChange`), so `useEnsureSummaryLoaded`
   * only runs as a recovery backstop instead of firing a duplicate request in
   * the same commit before the parent's reset effect aborts it.
   */
  managedContextReset?: boolean;
}

export interface UseDiffDataResult {
  // State (owned here since these are only used through this hook's surface)
  diffCache: Map<string, string>;
  loadingDiff: string | null;
  loading: boolean;
  loadError: boolean;
  loadErrorMessage: string | null;
  truncatedInfo: { total: number; truncated: boolean };

  // Setters (used by the parent's gitContextKey reset effect)
  setDiffCache: Dispatch<SetStateAction<Map<string, string>>>;
  setLoadError: Dispatch<SetStateAction<boolean>>;
  setLoadErrorMessage: Dispatch<SetStateAction<string | null>>;

  // Refs
  abortRef: React.MutableRefObject<AbortController | null>;
  needsRefreshRef: React.MutableRefObject<boolean>;
  /** The files the last refresh listed: the parent's context reset empties it with the list. */
  listedPathsRef: React.MutableRefObject<ReadonlySet<string>>;

  // Operations
  refresh: () => Promise<void>;
  /**
   * Refresh after a switch of git context: a summary this pane loaded for the
   * context moments ago, against the same git status, is shown again instead
   * of being asked for again.
   */
  refreshForContextChange: () => Promise<void>;
  loadDiffForFile: (filePath: string) => Promise<void>;
  requestFullDiff: (
    path: string,
  ) => Promise<{ oldValue: string; newValue: string; rawDiff?: string } | null>;
}

/**
 * The id dirty signals for this review are keyed on. Project mode has no
 * thread: project-scoped dirty signals use the project id.
 */
/** The git context a summary belongs to: a thread, or a project in project mode. */
function diffContextKey(threadId: string | undefined, projectModeId: string | null): string {
  return threadId ? `thread:${threadId}` : `project:${projectModeId ?? ''}`;
}

function dirtySignalScope(
  threadId: string | undefined,
  projectModeId: string | null,
): string | undefined {
  return threadId ?? projectModeId ?? undefined;
}

/**
 * Signal that the files moved when the status counts of the shown checkout do,
 * whoever read the status: a poll, the focus, a bulk read. Only a change within
 * one context counts; the first counts of another are its baseline.
 */
function useDirtyWhenCountsMove(
  contextKey: string | undefined,
  counts: readonly (number | undefined)[],
): void {
  const key = counts.includes(undefined) ? null : counts.join('|');
  const baseline = useRef<{ contextKey: string | undefined; key: string | null }>(null);
  useEffect(() => {
    const previous = baseline.current;
    if (previous?.contextKey === contextKey && key === null) return;
    baseline.current = { contextKey, key };
    if (!contextKey || previous?.contextKey !== contextKey || previous.key === null) return;
    if (previous.key !== key) useReviewPaneStore.getState().notifyDirty(contextKey);
  }, [contextKey, key]);
}

/**
 * Load the diffs again when the files change: at once for an action of the user
 * (or when the pane opens), and 2 s after an agent, or anyone else, paused.
 */
function useRefreshWhenFilesMove(
  { threadId, projectModeId }: GitView,
  refresh: () => Promise<void>,
  {
    reviewPaneOpen,
    needsRefreshRef,
    counts,
  }: {
    reviewPaneOpen: boolean;
    needsRefreshRef: React.MutableRefObject<boolean>;
    counts: readonly (number | undefined)[];
  },
): void {
  const contextKey = dirtySignalScope(threadId, projectModeId);
  useFilesChanged(threadId, projectModeId, () => {
    if (reviewPaneOpen) void refresh();
    else needsRefreshRef.current = true;
  });
  useAutoRefreshDiff(contextKey, refresh, 2000, reviewPaneOpen);
  useDirtyWhenCountsMove(contextKey, counts);
}

/**
 * Owns the diff-summary + per-file diff loading lifecycle for ReviewPane.
 * Three operations: `refresh` (full summary + auto-load selected file),
 * `loadDiffForFile` (lazy single-file load on selection), and `requestFullDiff`
 * (full-context fetch for the "show full file" toggle inside ExpandedDiffView).
 *
 * Coordinates aborts through `abortRef` and
 * uses an epoch counter so a stale awaited refresh can't overwrite fresh state
 * after a thread switch.
 *
 * Final piece of the ReviewPane god-file split — see
 * .claude/plans/reviewpane-split.md.
 */
/** A file whose diff a refresh reloads, with the side (staged or not) it shows. */
interface DiffLoad {
  path: string;
  staged: boolean;
}

/** The file a refresh selects, and the diffs it reloads. */
interface DiffReloadPlan {
  fileToLoad: string | null;
  loads: DiffLoad[];
}

/**
 * What a refresh reloads: the selected file (or the first one when the
 * selection is gone) and the expanded file when it is a different one.
 */
function planDiffReload(
  files: FileDiffSummary[],
  selectedFile: string | null,
  expandedFile: string | null,
): DiffReloadPlan {
  const paths = new Set(files.map((f) => f.path));
  const fileToLoad = pickFileToLoad(files, paths, selectedFile);
  const expanded = pickExpandedFile(paths, expandedFile, fileToLoad);
  const loads = [loadFor(files, fileToLoad), loadFor(files, expanded)].filter(
    (load): load is DiffLoad => load !== null,
  );
  return { fileToLoad, loads };
}

function pickFileToLoad(
  files: FileDiffSummary[],
  paths: Set<string>,
  selectedFile: string | null,
): string | null {
  if (selectedFile && paths.has(selectedFile)) return selectedFile;
  return firstPath(files);
}

function firstPath(files: FileDiffSummary[]): string | null {
  return files[0]?.path ?? null;
}

function pickExpandedFile(
  paths: Set<string>,
  expandedFile: string | null,
  fileToLoad: string | null,
): string | null {
  return expandedFile && expandedFile !== fileToLoad && paths.has(expandedFile)
    ? expandedFile
    : null;
}

function loadFor(files: FileDiffSummary[], path: string | null): DiffLoad | null {
  const summary = path ? files.find((s) => s.path === path) : undefined;
  return summary ? { path: summary.path, staged: summary.staged } : null;
}

/**
 * The checked files after a refresh: files that left the list are dropped, and
 * the ones that were not `listed` before are checked. A file the user unchecked
 * stays unchecked, so that a refresh never puts it back into what a commit or a
 * discard acts on. When every checked file left the list, the rest is checked.
 */
function nextCheckedFiles(
  prev: Set<string>,
  files: FileDiffSummary[],
  listed: ReadonlySet<string>,
): Set<string> {
  const paths = files.map((f) => f.path);
  const next = new Set(paths.filter((path) => prev.has(path) || !listed.has(path)));
  return next.size === 0 && prev.size > 0 ? new Set(paths) : next;
}

/** Checks the files each refresh adds to the list, and says which ones it listed. */
function useCheckNewFiles(setCheckedFiles: UseDiffDataArgs['setCheckedFiles']) {
  const listedPathsRef = useRef<ReadonlySet<string>>(new Set());
  const checkNewFiles = useCallback(
    (files: FileDiffSummary[]) => {
      const listed = listedPathsRef.current;
      listedPathsRef.current = new Set(files.map((f) => f.path));
      setCheckedFiles((prev) => nextCheckedFiles(prev, files, listed));
    },
    [setCheckedFiles],
  );
  return { listedPathsRef, checkNewFiles };
}

/** How long a loaded summary may be shown again on a switch back to its context. */
const SUMMARY_REUSE_MS = 15_000;

interface DiffTarget {
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
}

interface SubmoduleEntry {
  submodulePath: string;
  innerPath: string;
  staged: boolean;
}

/**
 * One file's diff for the thread (or project) in view. A file inside an
 * expanded submodule is asked for through the submodule.
 */
function fetchEntryDiff(
  { effectiveThreadId, projectModeId }: DiffTarget,
  filePath: string,
  entry: SubmoduleEntry | { staged: boolean },
  signal: AbortSignal | undefined,
  context?: 'full',
) {
  const { staged } = entry;
  const file =
    'submodulePath' in entry
      ? { path: entry.innerPath, submodule: entry.submodulePath, staged, context }
      : { path: filePath, staged, context };
  return askFileDiff({ threadId: effectiveThreadId, projectModeId }, file, signal);
}

interface EnsureSummaryLoadedArgs {
  ensureLoadedKeyRef: React.MutableRefObject<string | null>;
  appliedContextRef: React.MutableRefObject<string | null>;
  refreshingRef: React.MutableRefObject<boolean>;
  managedContextReset: boolean;
  contextKey: string;
  reviewPaneOpen: boolean;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  currentBranch: string | undefined;
  dirtyFileCount: number | undefined;
  linesAdded: number | undefined;
  linesDeleted: number | undefined;
  worktreeMissing: boolean;
  summaryCount: number;
  loading: boolean;
  loadError: boolean;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
}

/** The context and git-status snapshot an ensure-loaded refresh runs once for. */
function ensureLoadedKey({
  effectiveThreadId,
  projectModeId,
  currentBranch,
  dirtyFileCount,
  linesAdded,
  linesDeleted,
}: Pick<
  EnsureSummaryLoadedArgs,
  | 'effectiveThreadId'
  | 'projectModeId'
  | 'currentBranch'
  | 'dirtyFileCount'
  | 'linesAdded'
  | 'linesDeleted'
>): string {
  return [
    effectiveThreadId ?? projectModeId ?? 'unknown',
    currentBranch ?? 'unknown-branch',
    dirtyFileCount ?? 0,
    linesAdded ?? 0,
    linesDeleted ?? 0,
  ].join(':');
}

function useEnsureSummaryLoaded({
  ensureLoadedKeyRef,
  appliedContextRef,
  refreshingRef,
  managedContextReset,
  contextKey,
  reviewPaneOpen,
  hasGitContext,
  effectiveThreadId,
  projectModeId,
  currentBranch,
  dirtyFileCount,
  linesAdded,
  linesDeleted,
  worktreeMissing,
  summaryCount,
  loading,
  loadError,
  load,
  refresh,
}: EnsureSummaryLoadedArgs): void {
  const prevContextKeyRef = useRef<string | null>(null);

  // Ensure the visible Changes tab loads its summary, once per (context +
  // git-status snapshot). This single effect covers two cases that used to be
  // separate (and raced each other):
  //   1. Initial mount while already open — status may not be hydrated yet
  //      (snapshot 0:0:0); we still fire one load when not managed by a parent
  //      context-reset effect.
  //   2. Recovery — git status later reports a dirty worktree while the summary
  //      is still empty (an earlier refresh was missed/aborted during thread or
  //      right-pane hydration); the changed snapshot re-fires the load once.
  // The parent reset effect (use-review-state) is still the primary refresh on
  // context change; this is the local "if visible and empty, load once" guard.
  // Keying on the status snapshot caps it at one refresh per snapshot, so a
  // genuinely empty worktree can't loop.
  useEffect(() => {
    const contextChanged = contextKey !== prevContextKeyRef.current;
    prevContextKeyRef.current = contextKey;

    // Nothing to load until the worktree is back. Its status can then equal the
    // one before, so the latch is released for the restored worktree to load.
    if (worktreeMissing) {
      ensureLoadedKeyRef.current = null;
      return;
    }

    // NOTE: `loadError` is intentionally NOT a bail condition. A failed initial
    // refresh (e.g. the runner was still reconnecting on app entry) must not
    // permanently block recovery — when fresh git-status info later arrives the
    // key below changes and we retry. The per-snapshot key still caps retries to
    // one per status change, so a genuinely failing context can't tight-loop.
    if (!reviewPaneOpen || !hasGitContext || summaryCount > 0 || loading || refreshingRef.current) {
      if (!hasGitContext || summaryCount > 0) {
        ensureLoadedKeyRef.current = null;
      }
      return;
    }

    const key = ensureLoadedKey({
      effectiveThreadId,
      projectModeId,
      currentBranch,
      dirtyFileCount,
      linesAdded,
      linesDeleted,
    });
    if (ensureLoadedKeyRef.current === key) return;
    ensureLoadedKeyRef.current = key;
    // The parent's context-reset effect runs later in this same commit and owns
    // mount + context-change refreshes (including the reuse of a recent summary); firing
    // here would only start a request that gets aborted 0ms later.
    if (managedContextReset && contextChanged) return;
    // When the refresh that just ran for this context found no changes, asking
    // again only repeats its answer if git status agrees; if it does not, that
    // answer must not be reused.
    if (appliedContextRef.current !== contextKey) void load();
    else if (dirtyFileCount !== 0) void refresh();
  }, [
    reviewPaneOpen,
    hasGitContext,
    effectiveThreadId,
    projectModeId,
    currentBranch,
    dirtyFileCount,
    linesAdded,
    linesDeleted,
    worktreeMissing,
    summaryCount,
    loading,
    loadError,
    load,
    refresh,
    contextKey,
    ensureLoadedKeyRef,
    appliedContextRef,
    refreshingRef,
    managedContextReset,
  ]);
}

/**
 * Fire the deferred refresh when the review pane becomes visible. Uses the
 * needsRefreshRef flag set by the parent's gitContextKey reset effect when the
 * pane is hidden.
 */
function useDeferredRefresh(
  reviewPaneOpen: boolean,
  needsRefreshRef: React.MutableRefObject<boolean>,
  refresh: () => Promise<void>,
): void {
  const runDeferredRefresh = useStableCallback(() => {
    if (needsRefreshRef.current) {
      needsRefreshRef.current = false;
      refresh();
    }
  });
  useEffect(() => {
    if (reviewPaneOpen) runDeferredRefresh();
  }, [reviewPaneOpen, runDeferredRefresh]);
}

function emitRefreshOutcome(outcome: string, threadId: string, extra?: Record<string, string>) {
  metric('review.refresh_outcome', 1, {
    unit: '1',
    // oxlint-disable-next-line abbacchio/no-unbounded-metric-attribute -- read per thread, see CLAUDE.md
    attributes: { outcome, threadId, ...extra },
  });
}

export function useDiffData({
  hasGitContext,
  effectiveThreadId,
  projectModeId,
  selectedFile,
  expandedFile,
  reviewPaneOpen,
  currentBranch,
  summaries,
  setSummaries,
  submoduleExpansions,
  setSelectedFile,
  setCheckedFiles,
  dirtyFileCount,
  linesAdded,
  linesDeleted,
  worktreeMissing = false,
  managedContextReset = false,
}: UseDiffDataArgs): UseDiffDataResult {
  // Reconstruct the submodule resolver locally. Identical to the one in
  // useFileTreeState, duplicated to avoid a circular dependency: useFileTreeState
  // needs `summaries` (from this hook) while this hook needs the resolver to
  // route diff requests for inner files of expanded submodules.
  const resolveSubmoduleEntry = useCallback(
    (filePath: string): SubmoduleEntry | null => {
      for (const [submodulePath, inner] of submoduleExpansions) {
        const prefix = `${submodulePath}/`;
        if (!filePath.startsWith(prefix)) continue;
        const innerPath = filePath.slice(prefix.length);
        const innerSummary = inner.find((f) => f.path === innerPath);
        if (!innerSummary) continue;
        return { submodulePath, innerPath, staged: innerSummary.staged };
      }
      return null;
    },
    [submoduleExpansions],
  );

  const [diffCache, setDiffCache] = useState<Map<string, string>>(new Map());
  const [loadingDiff, setLoadingDiff] = useState<string | null>(null);
  const [truncatedInfo, setTruncatedInfo] = useState<{ total: number; truncated: boolean }>({
    total: 0,
    truncated: false,
  });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null);

  // AbortController for in-flight git requests. Aborted when the git context
  // changes (thread/project switch) to prevent piling up stale requests that
  // saturate the server's git process pool and cause progressive slowdown.
  const abortRef = useRef<AbortController | null>(null);

  // Monotonically increasing counter to detect stale refresh results. When a
  // new refresh starts, it captures the current value; if another refresh
  // starts before it finishes, the older one detects the mismatch and bails
  // out instead of overwriting state with stale data.
  const refreshEpochRef = useRef(0);

  // True while refresh() is running — used to suppress the selectedFile
  // effect from firing a duplicate diff/file load (refresh already loads it).
  const refreshingRef = useRef(false);

  // Track whether we need to refresh when the pane becomes visible.
  const needsRefreshRef = useRef(false);

  // Tracks the (context + git-status snapshot) that already triggered an
  // ensure-loaded refresh. Keying on the status snapshot lets a later dirty
  // update re-fire once (recovery) while preventing loops when the server
  // truly returns no files for that snapshot.
  const ensureLoadedKeyRef = useRef<string | null>(null);

  // The context whose summary the last refresh applied (null while one runs or
  // after one was discarded): with a clean git status the ensure-loaded effect
  // does not ask for that summary a second time.
  const appliedContextRef = useRef<string | null>(null);
  const contextKey = diffContextKey(effectiveThreadId, projectModeId);

  const { listedPathsRef, checkNewFiles } = useCheckNewFiles(setCheckedFiles);

  const runRefresh = useCallback(
    async (reuseRecent: boolean) => {
      if (!hasGitContext) return;
      refreshingRef.current = true;
      const epoch = ++refreshEpochRef.current;
      appliedContextRef.current = null;
      const view = { threadId: effectiveThreadId, projectModeId };
      const reused = reuseRecent ? recentDiffSummary(view, SUMMARY_REUSE_MS) : undefined;

      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const { signal } = ac;

      setLoadError(false);
      setLoadErrorMessage(null);

      // The runner can only refuse the summary (409). The status request asks
      // again only when the thread got another checkout.
      if (worktreeMissing) {
        refreshingRef.current = false;
        setLoading(false);
        if (effectiveThreadId) void fetchForThread(effectiveThreadId);
        return;
      }

      setLoading(true);

      // Fire git status refresh in parallel (don't await — it updates its own store).
      // A reused summary matched the status already in the store.
      if (!reused) {
        if (effectiveThreadId) fetchForThread(effectiveThreadId);
        else if (projectModeId) fetchProjectStatus(projectModeId);
      }

      const target = effectiveThreadId ?? projectModeId ?? 'unknown';
      const isStale = () => refreshEpochRef.current !== epoch || signal.aborted;

      const fetchFreshDiff = async (filePath: string, staged: boolean) => {
        setLoadingDiff(filePath);
        const diffResult = await askFileDiff(view, { path: filePath, staged }, signal);
        if (refreshEpochRef.current === epoch && diffResult.isOk() && !signal.aborted) {
          setDiffCache((prev) => new Map(prev).set(filePath, diffResult.value.diff));
        }
        setLoadingDiff((prev) => (prev === filePath ? null : prev));
      };

      // Superseded by a newer refresh, or this request was aborted (context
      // reset / thread switch): no state is written; the cleanup below still
      // clears `loading` when this is the live epoch.
      const discardRefresh = () => {
        // Permanent diagnostic: a discarded refresh is the prime suspect when
        // the Changes tab shows "No changes" on a dirty tree (result arrived
        // but was thrown away by the epoch/abort guard). See instrumentation
        // notes in packages/client/CLAUDE.md.
        emitRefreshOutcome(signal.aborted ? 'aborted' : 'superseded', target);
        // This refresh's result was thrown away, so `summaries` may still be the
        // empty array the reset effect left behind. Release the ensure-loaded
        // latch so its backstop effect re-fires and reloads the *settled*
        // context — otherwise a summary discarded during a thread switch leaves
        // the Changes tab stuck on "No changes" even though the tree is dirty.
        ensureLoadedKeyRef.current = null;
      };

      const reportLoadError = (error: DomainError) => {
        if (!isExpectedDiffLoadError(error)) {
          console.error('Failed to load diff summary:', error);
        }
        emitRefreshOutcome('error', target, { error: error.message });
        setLoadError(true);
        setLoadErrorMessage(error.message);
      };

      const applySummary = async (data: DiffSummaryResponse) => {
        emitRefreshOutcome('applied', target, {
          files: String(data.files.length),
          source: reused ? 'reused' : 'fetched',
        });
        appliedContextRef.current = contextKey;
        // Decide which visible files to reload before the state updates, so their
        // diff requests run in parallel with React batching.
        const plan = planDiffReload(data.files, selectedFile, expandedFile);
        setSummaries(data.files);
        setTruncatedInfo({ total: data.total, truncated: data.truncated });
        // A refresh means git state may have changed even if the same file paths
        // are still present. Clear stale per-path diffs before any fresh visible
        // diff responses can populate the cache again.
        setDiffCache(new Map());
        // Start visible diff fetches after publishing the summary, so the file
        // list does not depend on single-file diff timing.
        const diffLoads = signal.aborted
          ? []
          : plan.loads.map((load) => fetchFreshDiff(load.path, load.staged));
        checkNewFiles(data.files);
        if (plan.fileToLoad !== selectedFile) setSelectedFile(plan.fileToLoad);
        await Promise.all(diffLoads);
      };

      await withCleanup(
        async () => {
          if (reused) return applySummary(reused);
          const result = await askDiffSummary(view, signal);
          if (isStale()) return discardRefresh();
          if (result.isErr()) return reportLoadError(result.error);
          await applySummary(result.value);
        },
        () => {
          // Only the live refresh owns `loading`. A superseded refresh leaves the
          // flag to its successor; the live one always clears it — even if its
          // fetch was aborted — so the Changes tab never gets stuck on the spinner.
          if (refreshEpochRef.current === epoch) {
            // The epoch check gives the latest refresh exclusive ownership of loading.
            // react-doctor-disable-next-line no-loading-flag-reset-outside-finally
            setLoading(false);
            refreshingRef.current = false;
          }
        },
      );
    },
    [
      hasGitContext,
      worktreeMissing,
      effectiveThreadId,
      projectModeId,
      contextKey,
      selectedFile,
      expandedFile,
      setSelectedFile,
      setSummaries,
      checkNewFiles,
    ],
  );
  // What a kept answer says is still good for these: nothing moved since.
  const load = useCallback(() => runRefresh(false), [runRefresh]);
  // Asked for by the user, or after an action: the files may have changed.
  const refresh = useCallback(() => {
    checkoutMayHaveChanged({ threadId: effectiveThreadId, projectModeId });
    return runRefresh(false);
  }, [runRefresh, effectiveThreadId, projectModeId]);
  const statusKnown = dirtyFileCount !== undefined;
  const refreshForContextChange = useCallback(
    // Without a known status nothing tells that a kept summary is current.
    () => runRefresh(statusKnown),
    [runRefresh, statusKnown],
  );

  // Lazy load diff content for a specific file.
  const loadDiffForFile = useCallback(
    async (filePath: string) => {
      if (!hasGitContext || diffCache.has(filePath)) return;
      const submoduleEntry = resolveSubmoduleEntry(filePath);
      const summary = submoduleEntry ? null : summaries.find((s) => s.path === filePath);
      if (!submoduleEntry && !summary) return;
      const signal = abortRef.current?.signal;
      setLoadingDiff(filePath);
      const result = await fetchEntryDiff(
        { effectiveThreadId, projectModeId },
        filePath,
        submoduleEntry ?? { staged: summary!.staged },
        signal,
      );
      if (result.isOk() && !signal?.aborted) {
        setDiffCache((prev) => new Map(prev).set(filePath, result.value.diff));
      }
      setLoadingDiff((prev) => (prev === filePath ? null : prev));
    },
    [hasGitContext, diffCache, summaries, effectiveThreadId, projectModeId, resolveSubmoduleEntry],
  );

  // Fetch full-context diff for the "Show full file" toggle.
  const requestFullDiff = useCallback(
    async (path: string) => {
      if (!hasGitContext) return null;
      const submoduleEntry = resolveSubmoduleEntry(path);
      const summary = submoduleEntry ? null : summaries.find((s) => s.path === path);
      if (!submoduleEntry && !summary) return null;
      const signal = abortRef.current?.signal;
      const result = await fetchEntryDiff(
        { effectiveThreadId, projectModeId },
        path,
        submoduleEntry ?? { staged: summary!.staged },
        signal,
        'full',
      );
      if (result.isOk() && !signal?.aborted) {
        return {
          oldValue: parseDiffOld(result.value.diff),
          newValue: parseDiffNew(result.value.diff),
          rawDiff: result.value.diff,
        };
      }
      return null;
    },
    [hasGitContext, summaries, effectiveThreadId, projectModeId, resolveSubmoduleEntry],
  );

  // Load diff when selected file changes. Skip when refresh() is running — it
  // already loads the diff for the selected file inline, so firing here would
  // cause a duplicate request.
  const loadSelectedFileDiff = useStableCallback((path: string) => {
    if (!diffCache.has(path) && !refreshingRef.current) loadDiffForFile(path);
  });
  useEffect(() => {
    if (selectedFile) loadSelectedFileDiff(selectedFile);
  }, [selectedFile, loadSelectedFileDiff]);

  // Load diff when expanded file changes.
  useLoadDiffWhenMissing(expandedFile, diffCache, loadDiffForFile);

  useDeferredRefresh(reviewPaneOpen, needsRefreshRef, load);

  useEnsureSummaryLoaded({
    ensureLoadedKeyRef,
    appliedContextRef,
    refreshingRef,
    managedContextReset,
    contextKey,
    reviewPaneOpen,
    hasGitContext,
    effectiveThreadId,
    projectModeId,
    currentBranch,
    dirtyFileCount,
    linesAdded,
    linesDeleted,
    worktreeMissing,
    summaryCount: summaries.length,
    loading,
    loadError,
    load,
    refresh,
  });

  // The signal it waits for already made the kept answers old.
  const counts = [dirtyFileCount, linesAdded, linesDeleted];
  const view = { threadId: effectiveThreadId, projectModeId };
  useRefreshWhenFilesMove(view, load, { reviewPaneOpen, needsRefreshRef, counts });

  return {
    diffCache,
    loadingDiff,
    loading,
    loadError,
    loadErrorMessage,
    truncatedInfo,
    setDiffCache,
    setLoadError,
    setLoadErrorMessage,
    abortRef,
    needsRefreshRef,
    listedPathsRef,
    refresh,
    refreshForContextChange,
    loadDiffForFile,
    requestFullDiff,
  };
}
