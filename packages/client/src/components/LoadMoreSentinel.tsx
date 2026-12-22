import { useEffect, useRef, useState } from 'react';

import { LoadingMoreBar } from '@/components/LoadingMoreBar';
import { Spinner } from '@/components/ui/spinner';

/** Start the next page this far before the end of the list comes into view. */
const PRELOAD_MARGIN_PX = 200;

/**
 * Infinite scroll for a paged list: placed after the last row, it calls
 * `onLoadMore` when it scrolls into view and shows `LoadingMoreBar` while the page
 * loads. A list with no rows yet is on its first load, and shows a spinner.
 *
 * It fires once, then is rebuilt when a load finishes or the row count changes
 * (lists that reveal rows they already hold have no loading phase). A new
 * observer reports the current intersection at once, so a page too short to
 * fill the viewport keeps loading until it does (or `hasMore` turns false).
 * Callers render it only while the list has no error, so a failing page is not
 * retried in a loop.
 *
 * Outside a ScrollArea the root is the viewport; the browser still clips the
 * sentinel by any scrolling ancestor, so plain `overflow-auto` lists work too.
 */
export function LoadMoreSentinel({
  hasMore,
  loading = false,
  loadingMore = loading,
  itemCount,
  onLoadMore,
  testId,
  padded,
}: {
  hasMore: boolean;
  /** Any load of the list, a refresh included: no page is asked for meanwhile. */
  loading?: boolean;
  /** The load is of the next page (default: every load is). */
  loadingMore?: boolean;
  /** Rows shown so far; a change re-arms the observer. */
  itemCount: number;
  onLoadMore: () => void;
  testId: string;
  /** The list's scroll area has `p-2` (see `LoadingMoreBar`). */
  padded?: boolean;
}) {
  // A new row count remounts the element (`key` below), which re-arms the observer.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  // Callers pass a fresh callback each render; a ref keeps the observer from being rebuilt.
  const onLoadMoreRef = useRef(onLoadMore);
  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    if (!el || !hasMore || loading || typeof IntersectionObserver === 'undefined') return;
    // The list scrolls inside a ScrollArea viewport, not the window.
    const root = el.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        onLoadMoreRef.current();
      },
      { root, rootMargin: `0px 0px ${PRELOAD_MARGIN_PX}px 0px` },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, hasMore, loading]);

  if (!hasMore) return null;
  const firstLoad = loading && itemCount === 0;
  return (
    <>
      <div
        key={itemCount}
        ref={setEl}
        className={firstLoad ? 'flex justify-center py-4' : 'h-px'}
        data-testid={testId}
        aria-busy={loading}
      >
        {firstLoad && <Spinner size="sm" tone="muted" />}
      </div>
      <LoadingMoreBar
        loading={loadingMore && !firstLoad}
        testId={`${testId}-bar`}
        padded={padded}
      />
    </>
  );
}
