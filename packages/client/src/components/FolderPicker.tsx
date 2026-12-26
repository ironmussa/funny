import { findTextSearchMatches, normalizeSearchText } from '@funny/shared/lib/text-search';
import { HardDrive, ArrowLeft, ArrowRight, FolderPlus } from 'lucide-react';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { api } from '@/lib/api';
import type { BrowseListing } from '@/lib/api/browse';
import { whilePending } from '@/lib/while-pending';

import { BrowseRefusalNotice, type BrowseRefusal } from './folder-picker/BrowseRefusalNotice';
import { DirectoryListing } from './folder-picker/DirectoryListing';
import { FolderBreadcrumbs } from './folder-picker/FolderBreadcrumbs';
import { FolderSearchInput } from './folder-picker/FolderSearchInput';
import { NewFolderRow } from './folder-picker/NewFolderRow';

interface FolderPickerProps {
  onSelect: (path: string) => void;
  onClose: () => void;
}

interface DirEntry {
  name: string;
  path: string;
}

/** Split a path into breadcrumb segments with their full paths */
function buildBreadcrumbs(fullPath: string): Array<{ label: string; path: string }> {
  if (!fullPath) return [];

  // Handle Windows paths like C:\Users\foo and Unix /home/foo
  const isWindows = /^[A-Za-z]:\\/.test(fullPath);
  const sep = isWindows ? '\\' : '/';
  const parts = fullPath.split(sep).filter(Boolean);

  const crumbs: Array<{ label: string; path: string }> = [];

  if (isWindows) {
    // First part is drive letter like "C:"
    crumbs.push({ label: parts[0], path: parts[0] + '\\' });
    for (let i = 1; i < parts.length; i++) {
      crumbs.push({
        label: parts[i],
        path: parts.slice(0, i + 1).join(sep) + (i < parts.length - 1 ? '' : ''),
      });
    }
  } else {
    // Unix root
    crumbs.push({ label: '/', path: '/' });
    for (let i = 0; i < parts.length; i++) {
      crumbs.push({
        label: parts[i],
        path: '/' + parts.slice(0, i + 1).join(sep),
      });
    }
  }

  return crumbs;
}

/**
 * Back/forward history of the visited folders. `step` moves one entry and
 * answers the folder to load; the load that follows does not record itself.
 */
function useBrowseHistory() {
  const entriesRef = useRef<string[]>([]);
  const indexRef = useRef(-1);
  const isNavRef = useRef(false);
  // Mirrors the refs, so render does not read them.
  const [position, setPosition] = useState({ index: -1, length: 0 });

  const push = useCallback((path: string) => {
    if (isNavRef.current) {
      isNavRef.current = false;
      return;
    }
    // Truncate forward history
    entriesRef.current = [...entriesRef.current.slice(0, indexRef.current + 1), path];
    indexRef.current = entriesRef.current.length - 1;
    setPosition({ index: indexRef.current, length: entriesRef.current.length });
  }, []);

  const step = useCallback((delta: 1 | -1): string | null => {
    const next = indexRef.current + delta;
    if (next < 0 || next >= entriesRef.current.length) return null;
    indexRef.current = next;
    setPosition({ index: next, length: entriesRef.current.length });
    isNavRef.current = true;
    return entriesRef.current[next];
  }, []);

  return useMemo(
    () => ({
      canGoBack: position.index > 0,
      canGoForward: position.index < position.length - 1,
      push,
      step,
    }),
    [position, push, step],
  );
}

type Listing = BrowseListing;

/** Shows a listing: each field the response carries replaces what is shown. */
function applyListing(
  data: Listing,
  set: {
    setCurrentPath: (path: string) => void;
    setParentPath: (parent: Listing['parent']) => void;
    setDirs: (dirs: NonNullable<Listing['dirs']>) => void;
  },
): void {
  if (data.path) set.setCurrentPath(data.path);
  if (data.parent !== undefined) set.setParentPath(data.parent);
  if (data.dirs) set.setDirs(data.dirs);
}

/** "Allow this location": saves the refused folder on the runner, then opens it. */
function useAllowLocation(
  refusal: BrowseRefusal | null,
  setRefusal: (refusal: BrowseRefusal | null) => void,
  loadDir: (path: string) => Promise<void>,
) {
  const [allowing, setAllowing] = useState(false);
  const allow = async () => {
    if (!refusal) return;
    await whilePending(setAllowing, async () => {
      const result = await api.addAllowedBrowseRoot(refusal.path);
      if (result.isErr()) {
        setRefusal({ path: refusal.path, message: result.error.message, outsideHome: false });
        return;
      }
      await loadDir(result.value.added);
    });
  };
  return { allowing, allow };
}

/**
 * Opens a folder: shows its subfolders and records it in the history, or shows
 * why it could not be opened.
 */
function useLoadDir(set: {
  pushHistory: (path: string) => void;
  setError: (error: string) => void;
  setLoading: (loading: boolean) => void;
  setRefusal: (refusal: BrowseRefusal | null) => void;
  setSearch: (search: string) => void;
  setCurrentPath: (path: string) => void;
  setParentPath: (parent: string | null) => void;
  setDirs: (dirs: DirEntry[]) => void;
}) {
  const setters = useRef(set);
  return useCallback(async (path: string) => {
    const s = setters.current;
    s.setError('');
    await whilePending(s.setLoading, async () => {
      const listed = await listDirectory(path);
      if ('refusal' in listed) {
        s.setRefusal(listed.refusal);
        return;
      }
      const data = listed.data;
      s.setRefusal(null);
      applyListing(data, s);
      s.setSearch('');
      s.pushHistory(data.path);
      localStorage.setItem('funny:last-browse-path', data.path);
    });
  }, []);
}

/**
 * On mount: the drive roots and home folder, then the last folder browsed
 * (the home folder when there is none or it cannot be listed any more).
 */
function useInitialFolder(set: {
  loadDir: (path: string) => Promise<void>;
  pushHistory: (path: string) => void;
  setRoots: (roots: string[]) => void;
  setHome: (home: string) => void;
  setError: (error: string) => void;
  setLoading: (loading: boolean) => void;
  setCurrentPath: (path: string) => void;
  setParentPath: (parent: string | null) => void;
  setDirs: (dirs: DirEntry[]) => void;
}) {
  const { loadDir, pushHistory } = set;
  const setters = useRef(set);
  useEffect(() => {
    const s = setters.current;
    (async () => {
      const rootsResult = await api.browseRoots();
      if (rootsResult.isErr()) {
        s.setError(rootsResult.error.message);
        s.setLoading(false);
        return;
      }
      const data = rootsResult.value;
      s.setRoots(data.roots || []);
      s.setHome(data.home);
      const lastPath = localStorage.getItem('funny:last-browse-path');
      if (!lastPath || lastPath === data.home) {
        loadDir(data.home);
        return;
      }
      // Try saved path first; fall back to home on error
      const listResult = await api.browseList(lastPath);
      if (listResult.isErr() || listResult.value.error) {
        localStorage.removeItem('funny:last-browse-path');
        loadDir(data.home);
        return;
      }
      applyListing(listResult.value, s);
      pushHistory(listResult.value.path);
      s.setLoading(false);
    })();
    // Both helpers keep one identity, so this still runs once, on mount.
  }, [loadDir, pushHistory]);
}

/** The folders whose name matches the filter, names starting with it first. */
function filterDirs(dirs: DirEntry[], search: string): DirEntry[] {
  if (!search.trim()) return dirs;
  const q = normalizeSearchText(search);
  return dirs
    .filter((d) => findTextSearchMatches(d.name, q).length > 0)
    .sort((a, b) => {
      const aLower = normalizeSearchText(a.name);
      const bLower = normalizeSearchText(b.name);
      const aStartsWith = aLower.startsWith(q) ? 0 : 1;
      const bStartsWith = bLower.startsWith(q) ? 0 : 1;
      if (aStartsWith !== bStartsWith) return aStartsWith - bStartsWith;
      return aLower.length - bLower.length || aLower.localeCompare(bLower);
    });
}

/** Lists a directory; on failure, why it could not be opened. */
async function listDirectory(
  path: string,
): Promise<{ data: BrowseListing } | { refusal: BrowseRefusal }> {
  const result = await api.browseList(path);
  if (result.isErr()) {
    const outsideHome = 'code' in result.error && result.error.code === 'outside-home';
    return { refusal: { path, message: result.error.message, outsideHome } };
  }
  if (result.value.error) {
    return { refusal: { path, message: result.value.error, outsideHome: false } };
  }
  return { data: result.value };
}

/** The inline "New folder" row: its name, its error, and creating the folder then opening it. */
function useNewFolder(currentPath: string, loadDir: (path: string) => Promise<void>) {
  const [creating, setCreating] = useState(false);
  const [name, setNameState] = useState('');
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-focus the new folder input when it appears
  useEffect(() => {
    if (creating) inputRef.current?.focus();
  }, [creating]);

  const reset = (open: boolean) => {
    setCreating(open);
    setNameState('');
    setError('');
  };

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setError('');
    const result = await api.createDirectory(currentPath, trimmed);
    if (result.isErr()) {
      setError(result.error.message);
      return;
    }
    reset(false);
    // Navigate into the newly created folder
    loadDir(result.value.path);
  };

  return {
    creating,
    name,
    error,
    inputRef,
    setName: (value: string) => {
      setNameState(value);
      setError('');
    },
    start: () => reset(true),
    cancel: () => reset(false),
    create,
  };
}

export function FolderPicker({ onSelect, onClose }: FolderPickerProps) {
  const { t } = useTranslation();
  const [currentPath, setCurrentPath] = useState('');
  const [_parentPath, setParentPath] = useState<string | null>(null);
  const [dirs, setDirs] = useState<DirEntry[]>([]);
  const [roots, setRoots] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [home, setHome] = useState('');
  const [refusal, setRefusal] = useState<BrowseRefusal | null>(null);

  // Navigation history for back/forward
  const history = useBrowseHistory();
  const pushHistory = history.push;

  const loadDir = useLoadDir({
    pushHistory,
    setError,
    setLoading,
    setRefusal,
    setSearch,
    setCurrentPath,
    setParentPath,
    setDirs,
  });

  useInitialFolder({
    loadDir,
    pushHistory,
    setRoots,
    setHome,
    setError,
    setLoading,
    setCurrentPath,
    setParentPath,
    setDirs,
  });

  const filteredDirs = useMemo(() => filterDirs(dirs, search), [dirs, search]);

  const goStep = useCallback(
    (delta: 1 | -1) => {
      const path = history.step(delta);
      if (path !== null) loadDir(path);
    },
    [history, loadDir],
  );

  const { allowing, allow: allowRefusedLocation } = useAllowLocation(refusal, setRefusal, loadDir);

  const newFolder = useNewFolder(currentPath, loadDir);

  const breadcrumbs = useMemo(() => buildBreadcrumbs(currentPath), [currentPath]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Full screen on a phone (clear of the notch and home bar), a centered panel from md up */}
      <DialogContent
        flush
        square="below-md"
        className="flex h-dvh w-screen max-w-none flex-col md:h-[70vh] md:w-full md:max-w-[60vw]"
      >
        <div className="px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-2">
          <DialogHeader>
            <DialogTitle size="sm">{t('folderPicker.title')}</DialogTitle>
          </DialogHeader>
        </div>

        {/* Navigation bar: back/forward + breadcrumbs */}
        <div className="border-border bg-muted/30 flex items-center gap-1 border-b px-4 py-2">
          <TooltipIconButton
            size="icon-xs"
            onClick={() => goStep(-1)}
            disabled={!history.canGoBack}
            className="shrink-0"
            tooltip={t('folderPicker.back')}
          >
            <ArrowLeft className="icon-sm" />
          </TooltipIconButton>
          <TooltipIconButton
            size="icon-xs"
            onClick={() => goStep(1)}
            disabled={!history.canGoForward}
            className="shrink-0"
            tooltip={t('folderPicker.forward')}
          >
            <ArrowRight className="icon-sm" />
          </TooltipIconButton>

          <FolderBreadcrumbs breadcrumbs={breadcrumbs} onNavigate={loadDir} />

          <Button
            variant="muted"
            size="xs"
            onClick={newFolder.start}
            disabled={!currentPath || loading}
            className="ml-1 shrink-0"
            data-testid="folder-picker-new-folder"
          >
            <FolderPlus className="icon-xs mr-1" />
            {t('folderPicker.newFolder')}
          </Button>
        </div>

        {/* Drive roots (Windows only — empty on macOS/Linux) */}
        {roots.length > 0 && (
          <div className="border-border flex gap-1 border-b px-4 py-1.5">
            {roots.map((root) => (
              <Tooltip key={root}>
                <TooltipTrigger asChild>
                  <Button variant="muted" size="xs" onClick={() => loadDir(root)}>
                    <HardDrive className="icon-xs mr-1" />
                    {root.replace(':\\', '')}
                  </Button>
                </TooltipTrigger>
                <TooltipContent variant="mono">{root}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        )}

        {/* Search filter — stays mounted during navigation loads to avoid a layout jump */}
        {dirs.length > 0 && (
          <FolderSearchInput
            value={search}
            onChange={(value) => {
              setSearch(value);
              setRefusal(null);
            }}
            onOpenPath={(path) => void loadDir(path)}
          />
        )}

        <BrowseRefusalNotice
          refusal={refusal}
          home={home}
          allowing={allowing}
          onAllow={() => void allowRefusedLocation()}
        />

        {/* Directory listing */}
        <div className="flex min-h-0 flex-1 flex-col p-2">
          {/* Inline new folder creation */}
          {newFolder.creating && (
            <NewFolderRow
              inputRef={newFolder.inputRef}
              name={newFolder.name}
              onNameChange={newFolder.setName}
              onCreate={newFolder.create}
              onCancel={newFolder.cancel}
            />
          )}
          {newFolder.error && (
            <p className="text-status-error mb-1 px-2 text-xs">{newFolder.error}</p>
          )}

          <DirectoryListing
            error={error}
            loading={loading}
            dirs={dirs}
            filteredDirs={filteredDirs}
            onOpen={loadDir}
          />
        </div>

        {/* Actions */}
        <div className="shrink-0 pb-[env(safe-area-inset-bottom)]">
          <DialogFooter bordered="roomy" spaced>
            <Button variant="outline" size="sm" onClick={onClose}>
              {t('folderPicker.cancel')}
            </Button>
            <Button size="sm" onClick={() => onSelect(currentPath)} disabled={!currentPath}>
              {t('folderPicker.selectFolder')}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
