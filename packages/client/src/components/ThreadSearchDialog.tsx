import type { Thread } from '@funny/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createSearchParams, useNavigate, type SetURLSearchParams } from 'react-router-dom';

import { ThreadSearchPanel } from '@/components/all-threads/ThreadSearchPanel';
import {
  useThreadSearch,
  type ThreadSearchScope,
} from '@/components/all-threads/use-thread-search';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { readThreadRow } from '@/data/threads/read';
import { useProjectScope } from '@/hooks/use-project-scope';
import { afterPaint } from '@/lib/after-paint';
import { createClientLogger } from '@/lib/client-logger';
import { focusedThreadId } from '@/lib/thread-focus';
import { goToThread } from '@/navigation/go-to-thread';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';

const log = createClientLogger('thread-search-dialog');

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What choosing a thread does; opens it by default. The dialog closes either way. */
  onSelect?: (threadId: string) => void;
}

/**
 * The `/list` thread search (text, project, filters, sort) in a popup, opened
 * with Ctrl+Shift+L. Its search and filters live in the dialog, not in the URL,
 * so the page under it does not change until a thread is chosen.
 */
export function ThreadSearchDialog({ open, onOpenChange, onSelect }: Props) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        flush
        className="flex h-[90vh] w-[95vw] max-w-7xl flex-col overflow-hidden"
        data-testid="thread-search-dialog"
      >
        <DialogTitle className="sr-only">{t('allThreads.globalSearchPlaceholder')}</DialogTitle>
        {open && <ThreadSearchDialogBody onOpenChange={onOpenChange} onSelect={onSelect} />}
      </DialogContent>
    </Dialog>
  );
}

function ThreadSearchDialogBody({ onOpenChange, onSelect }: Omit<Props, 'open'>) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useLocalSearchParams();
  const scope = useDialogScope(setSearchParams);
  const model = useThreadSearch({ searchParams, setSearchParams, viewMode: 'list', scope });

  const handleSelect = useCallback(
    (thread: Thread) => {
      log.info({ threadId: thread.id, custom: !!onSelect }, 'thread_search.select');
      onOpenChange(false);
      if (onSelect) onSelect(thread.id);
      else goToThread(navigate, thread);
    },
    [navigate, onOpenChange, onSelect],
  );

  // The dialog focuses its first element on open; the search box should win.
  const { searchInputRef } = model;
  useEffect(() => {
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [searchInputRef]);

  // The popup and its search box show first. The rows take longer to draw, and
  // drawn together they held the shortcut's answer back.
  const [showThreads, setShowThreads] = useState(false);
  useEffect(() => afterPaint(() => setShowThreads(true)), []);

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-1">
      <ThreadSearchPanel model={model} onThreadSelect={handleSelect} showThreads={showThreads} />
    </div>
  );
}

/**
 * Opened from a project of the thread list ("Search all"), the popup starts on
 * the threads a person started, as that list shows no factory or automation
 * ones. The filter can be cleared like any other.
 */
function initialSearchParams(): URLSearchParams {
  const fromThreadList = useUIStore.getState().threadSearchProjectId !== undefined;
  return new URLSearchParams(fromThreadList ? { origin: 'user' } : undefined);
}

/** URL-like search params kept in component state, with react-router's setter shape. */
function useLocalSearchParams(): [URLSearchParams, SetURLSearchParams] {
  const [params, setParams] = useState(initialSearchParams);
  const set = useCallback<SetURLSearchParams>((next) => {
    setParams((prev) => createSearchParams(next instanceof Function ? next(prev) : next));
  }, []);
  return [params, set];
}

/**
 * The project the popup was opened on ("View all" of a project), else the
 * focused thread's, else the selected project.
 */
function initialProjectId(): string | null {
  const asked = useUIStore.getState().threadSearchProjectId;
  if (asked !== undefined) return asked;
  return (
    readThreadRow(focusedThreadId())?.projectId ||
    useProjectStore.getState().selectedProjectId ||
    null
  );
}

/**
 * The dialog's project filter: starts on the project it was opened on, else the current thread's (as the
 * `/list` page Ctrl+Shift+L used to open), else every picked project. Changing
 * it does not change the app's project scope.
 */
function useDialogScope(setSearchParams: SetURLSearchParams): ThreadSearchScope {
  const appScope = useProjectScope();
  const [projectId, setProjectId] = useState<string | null>(initialProjectId);
  return useMemo(
    () => ({
      projectId,
      projectIds: projectId ? [projectId] : appScope.projectIds,
      setProjectId: (id, options) => {
        setProjectId(id);
        if (options?.search) setSearchParams(options.search);
      },
    }),
    [projectId, appScope.projectIds, setSearchParams],
  );
}
