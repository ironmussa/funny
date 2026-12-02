import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { createClientLogger } from '@/lib/client-logger';
import { NOT_SYNCED, decideGridUrlSync, gridThreadOf, withGridThread } from '@/lib/grid-url';

import { openThreadInGrid } from './grid-thread-opener';

const log = createClientLogger('LiveColumnsView');

/**
 * Keeps the grid's selected thread and its URL (`?thread=<id>`) in step: a
 * selection is written to the URL without a history entry, and a URL that
 * names a thread (a pasted link, back / forward) opens it in the grid as the
 * thread list does. Call it after the grid's selection resolution and opener
 * registration, so a pasted thread wins over the first-cell auto-selection.
 */
export function useGridUrlSelection(selected: string | null): void {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useStableNavigate();
  const lastSynced = useRef<string | null | typeof NOT_SYNCED>(NOT_SYNCED);
  const inUrl = gridThreadOf(search);

  useEffect(() => {
    // Leaving the grid: the next route is not the grid's, never write to it.
    if (!parseRoute(pathname).liveColumns) return;
    const decision = decideGridUrlSync({ selected, inUrl, lastSynced: lastSynced.current });
    if (decision.kind === 'none') {
      lastSynced.current = selected;
      return;
    }
    if (decision.kind === 'open') {
      lastSynced.current = decision.threadId;
      if (openThreadInGrid(decision.threadId)) {
        log.info({ threadId: decision.threadId }, 'grid.open_from_url');
      }
      return;
    }
    lastSynced.current = decision.threadId;
    navigate(
      { pathname, search: withGridThread(search, decision.threadId), hash },
      { replace: true, state },
    );
  }, [selected, inUrl, pathname, search, hash, state, navigate]);
}
