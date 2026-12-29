import type { FileDiffSummary } from '@funny/shared';
import { filterByPath } from '@funny/shared/file-filter';
import { FolderMinus, FolderOpen, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { FileTree } from '@/components/FileTree';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { SearchBar } from '@/components/ui/search-bar';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useProjects } from '@/data/projects/hooks';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { getFileExtension } from '@/hooks/use-highlight';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { collectAllFolderPaths } from '@/lib/file-tree';
import { isMediaFile } from '@/lib/media-preview';
import { useThreadById } from '@/lib/thread-selectors';
import { getVisualizerForFileExt } from '@/lib/visualizer-registry';
import { useInternalEditorStore } from '@/stores/internal-editor-store';
import { useMediaPreviewStore } from '@/stores/media-preview-store';
import { useThreadWorktreePath } from '@/stores/thread-context';
import { useUIStore } from '@/stores/ui-store';

const log = createClientLogger('project-files-pane');

const MAX_FILES = 10000;
const FILTER_DEBOUNCE_MS = 250;
const COLLAPSED_STORAGE_PREFIX = 'project-files-collapsed:';

function collapsedStorageKey(basePath: string | undefined): string | null {
  return basePath ? `${COLLAPSED_STORAGE_PREFIX}${basePath}` : null;
}

function loadCollapsed(basePath: string | undefined): Set<string> | null {
  const key = collapsedStorageKey(basePath);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed))
      return new Set(parsed.filter((v): v is string => typeof v === 'string'));
  } catch {}
  return null;
}

function saveCollapsed(basePath: string | undefined, set: Set<string>): void {
  const key = collapsedStorageKey(basePath);
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify([...set]));
  } catch {}
}

/** True for a string value. */
function isString(value: unknown): value is string {
  return typeof value === 'string';
}

interface RemoteFilter {
  text: string;
  caseSensitive: boolean;
}

/**
 * The filter the runner applies to the WHOLE listing before the limit, so a
 * file past the first MAX_FILES (behind a large ignored virtualenv, say) is
 * still found. Debounced so typing does not send a request per key.
 *
 * `searching` is true until the tree shows the answer for what was typed (the
 * caller reports it with `setShownFilter`), so the pane says it is searching
 * instead of showing a stale partial list.
 */
function useRemoteFilter(query: string, caseSensitive: boolean) {
  const [remoteFilter, setRemoteFilter] = useState<RemoteFilter>({
    text: '',
    caseSensitive: false,
  });
  useEffect(() => {
    const text = query.trim();
    const timer = setTimeout(
      () =>
        setRemoteFilter((prev) =>
          prev.text === text && prev.caseSensitive === caseSensitive
            ? prev
            : { text, caseSensitive },
        ),
      text ? FILTER_DEBOUNCE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [query, caseSensitive]);

  const [shownFilter, setShownFilter] = useState(remoteFilter);
  const typed = query.trim();
  const searching =
    typed !== shownFilter.text || (typed !== '' && caseSensitive !== shownFilter.caseSensitive);

  return { remoteFilter, searching, setShownFilter };
}

/**
 * The folders closed while a filter is typed: none at first, so every match is
 * in view, and again none each time the query changes. Kept apart from the
 * project's own folders, which come back as they were once the filter is cleared.
 */
function useFilterCollapsed(query: string) {
  const [state, setState] = useState({ query, collapsed: new Set<string>() });
  if (state.query !== query) setState({ query, collapsed: new Set() });
  const setCollapsed = useCallback(
    (collapsed: Set<string>) => setState({ query, collapsed }),
    [query],
  );
  return [state.collapsed, setCollapsed] as const;
}

/** What `browseFiles` is asked besides the path: the remote filter and a forced relisting. */
function browseOptions(remoteFilter: RemoteFilter, refresh: boolean) {
  const filtered = remoteFilter.text !== '';
  if (!filtered && !refresh) return undefined;
  return { ...(filtered && { filter: remoteFilter }), ...(refresh && { refresh }) };
}

/** The filter box's count: empty without a query, "Searching…" until the answer shows. */
function filterResultLabel(
  query: string,
  searching: boolean,
  count: number,
  truncated: boolean,
  t: (key: string, defaultValue: string) => string,
): string {
  if (!query) return '';
  if (searching) return t('projectFiles.searching', 'Searching…');
  return `${count}${truncated ? '+' : ''}`;
}

/** Which placeholder the pane shows instead of the tree, if any. */
function emptyPaneState(p: {
  basePath: string | undefined;
  loading: boolean;
  fileCount: number;
  matchCount: number;
  searching: boolean;
}): 'no-project' | 'loading' | 'searching' | 'empty' | null {
  if (!p.basePath) return 'no-project';
  if (p.loading && p.fileCount === 0) return 'loading';
  if (p.matchCount > 0) return null;
  return p.searching ? 'searching' : 'empty';
}

type PaneState = NonNullable<ReturnType<typeof emptyPaneState>>;

/** What the pane shows instead of the tree: no project, loading, searching or no files. */
function FilesPlaceholder({ state, query }: { state: PaneState; query: string }) {
  const { t } = useTranslation();
  if (state === 'no-project') {
    return <EmptyState title={t('projectFiles.noProject', 'Select a project first')} />;
  }
  if (state === 'loading') {
    return (
      <LoadingState
        testId="project-files-loading"
        label={t('projectFiles.loading', 'Loading files...')}
      />
    );
  }
  if (state === 'searching') {
    return (
      <LoadingState
        testId="project-files-searching"
        label={t('projectFiles.searching', 'Searching…')}
      />
    );
  }
  const title = query
    ? t('projectFiles.noMatches', 'No files match your filter')
    : t('projectFiles.empty', 'No files in this project');
  return <EmptyState title={title} />;
}

export function ProjectFilesPane() {
  const { t } = useTranslation();
  const designViewDesignId = useUIStore((s) => s.designViewDesignId);
  const selectedProjectId = useRightPaneProjectId();
  const selectedThreadId = useFocusedThreadId();
  const lightThread = useThreadById(selectedThreadId);
  const projects = useProjects();
  const project = projects.find((p) => p.id === selectedProjectId);
  const activeThreadWorktreePath = useThreadWorktreePath();

  const basePath = useMemo(() => {
    if (designViewDesignId && project?.path) {
      return `${project.path}/designs/${designViewDesignId}`;
    }
    return activeThreadWorktreePath || lightThread?.worktreePath || project?.path;
  }, [designViewDesignId, project?.path, activeThreadWorktreePath, lightThread?.worktreePath]);

  const [files, setFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [query, setQuery] = useState('');
  const [queryCaseSensitive, setQueryCaseSensitive] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const requestIdRef = useRef(0);
  // The base path whose collapsed folders are settled (saved, or collapsed once after the first load).
  const collapsedInitializedRef = useRef<string | null>(null);

  // Restore the saved collapsed folders each time the base path changes.
  const [collapsedFor, setCollapsedFor] = useState<string | undefined | null>(null);
  if (collapsedFor !== basePath) {
    setCollapsedFor(basePath);
    setCollapsedFolders(loadCollapsed(basePath) ?? new Set());
  }

  useEffect(() => {
    collapsedInitializedRef.current = loadCollapsed(basePath) ? (basePath ?? null) : null;
  }, [basePath]);

  const { remoteFilter, searching, setShownFilter } = useRemoteFilter(query, queryCaseSensitive);

  // `refresh` makes the runner list the directory again instead of answering
  // from the list it keeps (the refresh button).
  const fetchFiles = useCallback(
    (refresh = false) => {
      if (!basePath) return;
      const requestId = ++requestIdRef.current;
      const filtered = remoteFilter.text !== '';
      const options = browseOptions(remoteFilter, refresh);

      api.browseFiles(basePath, undefined, MAX_FILES, options).then((result) => {
        if (requestId !== requestIdRef.current) return;
        if (result.isOk()) {
          const normalized = result.value.files.map((f) => (isString(f) ? f : f.path));
          setFiles(normalized);
          setTruncated(result.value.truncated);
          // Without a saved state, a project's folders start collapsed (decided
          // on the full listing, never on a filtered one).
          if (!filtered && collapsedInitializedRef.current !== basePath && normalized.length > 0) {
            const allFolders = collectAllFolderPaths(
              normalized.map((path) => ({ path, status: 'modified', staged: false })),
            );
            setCollapsedFolders(allFolders);
            saveCollapsed(basePath, allFolders);
            collapsedInitializedRef.current = basePath;
          }
        } else {
          log.error('Failed to load project files', { error: String(result.error) });
          setFiles([]);
          setTruncated(false);
        }
        setShownFilter(remoteFilter);
        setLoading(false);
      });
    },
    [basePath, remoteFilter, setShownFilter],
  );

  const loadFiles = useCallback(() => {
    if (!basePath) return;
    setLoading(true);
    fetchFiles(true);
  }, [basePath, fetchFiles]);

  // Show the loader each time the base path changes; the effect below fetches its files.
  const [loadingFor, setLoadingFor] = useState<string | undefined>(undefined);
  if (loadingFor !== basePath) {
    setLoadingFor(basePath);
    if (basePath) setLoading(true);
  }

  const cancelPendingRequests = useCallback(() => {
    requestIdRef.current++;
  }, []);

  useEffect(() => {
    fetchFiles();
    return cancelPendingRequests;
  }, [fetchFiles, cancelPendingRequests]);

  const allSummaries = useMemo<FileDiffSummary[]>(
    () =>
      files.map((path) => ({
        path,
        status: 'modified',
        staged: false,
      })),
    [files],
  );

  const filteredSummaries = useMemo(
    () => filterByPath(allSummaries, query, queryCaseSensitive, (s) => s.path),
    [allSummaries, query, queryCaseSensitive],
  );

  const filtering = query.trim() !== '';
  const [filterCollapsed, setFilterCollapsed] = useFilterCollapsed(query.trim());

  const handleCollapsedChange = useCallback(
    (next: Set<string>) => {
      if (filtering) {
        setFilterCollapsed(next);
        return;
      }
      setCollapsedFolders(next);
      saveCollapsed(basePath, next);
    },
    [basePath, filtering, setFilterCollapsed],
  );

  const handleCollapseAll = useCallback(() => {
    handleCollapsedChange(collectAllFolderPaths(filteredSummaries));
  }, [filteredSummaries, handleCollapsedChange]);

  const handleExpandAll = useCallback(() => {
    handleCollapsedChange(new Set());
  }, [handleCollapsedChange]);

  const handleFileClick = useCallback(
    (relativePath: string) => {
      if (!basePath) return;
      const absolutePath = `${basePath}/${relativePath}`;
      const fileName = relativePath.split('/').pop() ?? relativePath;
      if (isMediaFile(fileName)) {
        useMediaPreviewStore.getState().open(absolutePath);
        return;
      }
      // A binary visualizer (e.g. an installed Parquet/image extension) reads
      // raw bytes, not text — open it in the dialog without a text fetch.
      if (getVisualizerForFileExt(getFileExtension(fileName))?.contributes.binary) {
        useInternalEditorStore.getState().openBinaryFile(absolutePath);
        return;
      }
      void useInternalEditorStore.getState().openFile(absolutePath);
    },
    [basePath],
  );

  const paneState = emptyPaneState({
    basePath,
    loading,
    fileCount: files.length,
    matchCount: filteredSummaries.length,
    searching,
  });

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="border-border flex shrink-0 items-center gap-0.5 border-b px-2 py-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="muted"
              size="icon-xs"
              onClick={handleCollapseAll}
              disabled={!basePath || files.length === 0}
              data-testid="project-files-collapse-all"
            >
              <FolderMinus className="icon-base" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {t('common.collapseAll', 'Collapse all folders')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="muted"
              size="icon-xs"
              onClick={handleExpandAll}
              disabled={!basePath || files.length === 0}
              data-testid="project-files-expand-all"
            >
              <FolderOpen className="icon-base" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {t('common.expandAll', 'Expand all folders')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="muted"
              size="icon-xs"
              onClick={loadFiles}
              disabled={loading || !basePath}
              data-testid="project-files-refresh"
            >
              <Spinner icon={RefreshCw} size="base" spinning={loading || searching} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('common.refresh', 'Refresh')}</TooltipContent>
        </Tooltip>
      </div>

      <div className="border-sidebar-border shrink-0 border-b px-2 py-1">
        <SearchBar
          query={query}
          onQueryChange={setQuery}
          placeholder={t('projectFiles.filterPlaceholder', 'Filter files (*.pdf, !*.log)')}
          totalMatches={filteredSummaries.length}
          resultLabel={filterResultLabel(query, searching, filteredSummaries.length, truncated, t)}
          caseSensitive={queryCaseSensitive}
          onCaseSensitiveChange={setQueryCaseSensitive}
          onClose={query ? () => setQuery('') : undefined}
          autoFocus={false}
          testIdPrefix="project-files-filter"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {paneState ? (
          <FilesPlaceholder state={paneState} query={query} />
        ) : (
          <FileTree
            files={filteredSummaries}
            onFileClick={handleFileClick}
            basePath={basePath}
            virtualize
            hideStatus
            hideDiffStats
            searchQuery={query}
            testIdPrefix="project-files"
            collapsedFolders={filtering ? filterCollapsed : collapsedFolders}
            onCollapsedFoldersChange={handleCollapsedChange}
          />
        )}
      </div>

      {truncated && (
        <div className="border-border text-muted-foreground shrink-0 border-t px-3 py-1.5 text-center text-xs">
          {t('projectFiles.truncated', {
            limit: MAX_FILES,
            defaultValue: `Showing first ${MAX_FILES} files`,
          })}
        </div>
      )}
    </div>
  );
}
