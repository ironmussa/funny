import { useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useProjectById } from '@/data/projects/hooks';
import { useThreadById } from '@/data/threads/hooks';
import { useSidebarActiveThreadId } from '@/hooks/use-sidebar-active-thread-id';
import { createClientLogger } from '@/lib/client-logger';
import { cleanThreadTitle } from '@/lib/thread-title';
import { isScratch } from '@/lib/thread-variant';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore, type ThreadState } from '@/stores/thread-store';

const log = createClientLogger('document-title');

type ThreadLike = {
  id?: string;
  isScratch?: boolean;
  title?: string | null;
  projectId?: string;
};

/**
 * Pure title builder — exported for tests.
 *
 * `funny — <thread title>` for a focused thread (cleaned like the sidebar:
 * titles of threads created with attachments start with the
 * `<referenced-files>` block); with no thread, or one without a title yet,
 * `funny — <project>`. The branch is never shown.
 */
export function formatDocumentTitle(opts: {
  threadTitle?: string | null;
  projectName?: string;
}): string {
  const title = opts.threadTitle ? cleanThreadTitle(opts.threadTitle).displayTitle.trim() : '';
  const subject = title || opts.projectName;
  return subject ? `funny — ${subject}` : 'funny';
}

/** Project shown in the title: the focused (non-scratch) thread's, else the selection. */
function titleProjectId(
  thread: ThreadLike | null,
  selectedProjectId: string | null,
): string | undefined {
  if (thread && isScratch(thread)) return undefined;
  return thread?.projectId || selectedProjectId || undefined;
}

/**
 * Only the loaded payload's fields the title reads. The payload object is
 * replaced on every streaming flush (messages, tool calls), so selecting it
 * whole re-rendered the app root at stream rate; with `useShallow` the
 * selection only changes when one of these fields does.
 */
function pickTitleThread(s: Pick<ThreadState, 'activeThread'>): ThreadLike | null {
  const t = s.activeThread;
  if (!t) return null;
  return {
    id: t.id,
    isScratch: t.isScratch,
    title: t.title,
    projectId: t.projectId,
  };
}

/**
 * The focused thread's row, falling back to the loaded right-pane payload.
 * Focused is what the sidebar highlights: the selected grid column while the
 * grid is open (it has no URL), else the thread in the URL.
 */
function useFocusThread(): ThreadLike | null {
  const focusThreadId = useSidebarActiveThreadId();
  const listedThread = useThreadById(focusThreadId);
  const loadedThread = useThreadStore(useShallow(pickTitleThread));
  return listedThread ?? loadedThread;
}

export function useDocumentTitle(): void {
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  // Focused thread follows the URL / grid selection, not the async
  // selectedThreadId — the latter lagged a switch and flashed the previous title.
  const focusThread = useFocusThread();
  const threadTitle = focusThread?.title;

  const projectId = titleProjectId(focusThread, selectedProjectId);
  const projectName = useProjectById(projectId)?.name;

  const focusThreadId = focusThread?.id;
  const prevTitleRef = useRef<string | null>(null);

  useEffect(() => {
    const title = formatDocumentTitle({ threadTitle, projectName });
    document.title = title;

    // Permanent debug trace of every title transition — enable at runtime with
    // `__funnyLog.setNamespaceLevel('document-title', 'debug')` to diagnose
    // tab-title flicker on thread switches. Off in prod by default; logs only on
    // an actual title change.
    if (title !== prevTitleRef.current) {
      log.debug('title changed', {
        from: prevTitleRef.current,
        to: title,
        focusThreadId: focusThreadId ?? null,
        projectName: projectName ?? null,
      });
      prevTitleRef.current = title;
    }
  }, [threadTitle, projectName, focusThreadId]);
}
