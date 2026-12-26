import type { InboxItem, InboxThread } from '@funny/shared';
import { useContext, useEffect } from 'react';
import { useLocation } from 'react-router-dom';

import { useProjects } from '@/data/projects/hooks';
import { LeftViewScope } from '@/hooks/use-left-view';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { leftViewOf } from '@/lib/left-view';

/**
 * Keeps a run open beside the inbox: with no thread in the URL (`/inbox`), it
 * opens the most recent listed run that has one. A thread already open stays
 * when a newer run arrives or the filters change, so nobody loses what they
 * are reading. Does nothing outside the app shell's inbox (`LeftViewScope`).
 */
export function useOpenLatestRun(
  /** The listed runs, most recent first. */
  items: InboxItem[],
  /** The list of runs is shown, not the automations. */
  enabled: boolean,
  open: (thread: InboxThread) => void,
): void {
  const { key, pathname, search } = useLocation();
  const inShell = useContext(LeftViewScope) === 'inbox';
  const projects = useProjects();
  const { view, fillsWindow } = leftViewOf(pathname, search);
  const alone = enabled && inShell && view === 'inbox' && fillsWindow;
  const latest = items.find((item) => item.thread)?.thread;
  // Until the projects load, the scope the URL names is not remembered yet, and
  // the thread's URL would lose it.
  const ready = !!latest && projects.some((p) => p.id === latest.projectId);

  const latestId = latest?.id;
  const openLatest = useStableCallback(() => {
    if (latest) open(latest);
  });

  // Once per visit to `/inbox` (`key`) and per latest run.
  useEffect(() => {
    if (alone && ready) openLatest();
  }, [alone, ready, latestId, key, openLatest]);
}
