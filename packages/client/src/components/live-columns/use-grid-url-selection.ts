import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { createClientLogger } from '@/lib/client-logger';
import {
  NOT_SYNCED,
  NO_PENDING_WRITE,
  decideGridUrlSync,
  gridThreadOf,
  withGridThread,
} from '@/lib/grid-url';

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
  const pendingWrite = useRef<string | null | typeof NO_PENDING_WRITE>(NO_PENDING_WRITE);
  const inUrl = gridThreadOf(search);

  useEffect(() => {
    // Leaving the grid: the next route is not the grid's, never write to it.
    // A write that had not landed never will: the route moved on.
    if (!parseRoute(pathname).liveColumns) {
      pendingWrite.current = NO_PENDING_WRITE;
      return;
    }
    const decision = decideGridUrlSync({
      selected,
      inUrl,
      lastSynced: lastSynced.current,
      pendingWrite: pendingWrite.current,
    });
    if (decision.kind === 'wait') return;
    // The URL shows our last write (or there was none): it has landed.
    pendingWrite.current = NO_PENDING_WRITE;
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
    pendingWrite.current = decision.threadId;
    // From the address bar, not `search`: the router shows a navigation later than
    // the selection changes, so `search` may still name the filter from before a
    // project was added to it, and writing it back would undo that.
    const liveSearch = window.location.search;
    navigate(
      { pathname, search: withGridThread(liveSearch, decision.threadId), hash },
      { replace: true, state },
    );
  }, [selected, inUrl, pathname, search, hash, state, navigate]);
}
