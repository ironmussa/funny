import { useCallback } from 'react';
import { useLocation } from 'react-router-dom';

import { useLeftView } from '@/hooks/use-left-view';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { LEFT_VIEW_ROUTES, withBoardFilters } from '@/lib/left-view';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';

/**
 * Closes the thread opened from a board (`?left=<view>`): the board is shown
 * alone, for the projects the app is narrowed to and with its filters. A
 * history entry, so back reopens the thread. Null when no such thread is open,
 * and beside the inbox, which always shows a run (`useOpenLatestRun`).
 */
export function useCloseBesideBoard(): (() => void) | null {
  const navigate = useStableNavigate();
  const { search } = useLocation();
  const { view, fillsWindow } = useLeftView();
  const { projectIds } = useProjectScope();
  const close = useCallback(() => {
    if (view === 'threads') return;
    const board = scopedViewPath(LEFT_VIEW_ROUTES[view], projectIds);
    navigate(buildPath(withBoardFilters(board, search)));
  }, [navigate, view, projectIds, search]);
  return view === 'threads' || view === 'inbox' || fillsWindow ? null : close;
}
