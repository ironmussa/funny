import type { Virtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef } from 'react';

import { findThreadBranchRowIndex, type GraphEntry } from '@/components/commit-graph/graph-entry';

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Brings the open thread's branch tip into view once per thread (and again if
 * its branch changes), so selecting a thread shows where it sits in the
 * history. Later scrolling by the user is left alone.
 *
 * It glides there when the list was already on screen, so the move shows where
 * the branch is relative to the last one; a list that has just appeared (the tab
 * opened, another repository's log loaded) opens at the branch in one step.
 */
export function useScrollToThreadBranch({
  threadId,
  threadBranch,
  entries,
  visible,
  virtualizer,
}: {
  threadId: string | undefined;
  threadBranch: string | null;
  entries: readonly GraphEntry[];
  visible: boolean;
  virtualizer: Pick<Virtualizer<HTMLDivElement, Element>, 'scrollToIndex'>;
}) {
  const scrolledKeyRef = useRef<string | null>(null);
  const onScreenRef = useRef(false);
  const index = useMemo(
    () => findThreadBranchRowIndex(entries, threadBranch),
    [entries, threadBranch],
  );
  const listShown = visible && entries.length > 0;
  useEffect(() => {
    const wasOnScreen = onScreenRef.current;
    onScreenRef.current = listShown;
    if (!listShown || !threadId || !threadBranch || index < 0) return;
    const key = `${threadId}::${threadBranch}`;
    if (scrolledKeyRef.current === key) return;
    scrolledKeyRef.current = key;
    virtualizer.scrollToIndex(index, {
      align: 'center',
      behavior: wasOnScreen && !prefersReducedMotion() ? 'smooth' : 'auto',
    });
  }, [listShown, threadId, threadBranch, index, virtualizer]);
}
