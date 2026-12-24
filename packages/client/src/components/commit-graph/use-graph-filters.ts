import { useCallback, useRef, useState } from 'react';

import type { CommitSyncFilter } from '@/lib/git-history-search';

/**
 * The graph's list filters: search query, sync filter and authors, each with a
 * synchronous ref mirror so the background pager reads the current value
 * instead of a stale closure.
 */
export function useGraphFilters() {
  // Search bar (always visible): a list FILTER over the loaded commits, matching
  // the commit's subject, body, or any branch/tag ref it carries (see
  // commitMatchesQuery).
  const [searchQuery, setSearchQuery] = useState('');
  const searchQueryRef = useRef('');
  // The search bar's Aa toggle: match the query's exact case.
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [syncFilter, setSyncFilter] = useState<CommitSyncFilter>('all');
  const syncFilterRef = useRef<CommitSyncFilter>('all');
  const [authors, setAuthors] = useState<string[]>([]);
  const authorsRef = useRef<string[]>([]);
  const updateAuthors = useCallback((next: string[]) => {
    authorsRef.current = next;
    setAuthors(next);
  }, []);
  const setSearchQueryNow = useCallback((next: string) => {
    searchQueryRef.current = next;
    setSearchQuery(next);
  }, []);
  const toggleSyncFilter = useCallback((filter: Exclude<CommitSyncFilter, 'all'>) => {
    const next = syncFilterRef.current === filter ? 'all' : filter;
    syncFilterRef.current = next;
    setSyncFilter(next);
  }, []);
  /** True while any filter wants more history paged in. */
  const wantsFilteredHistory = useCallback(
    () =>
      searchQueryRef.current.trim().length > 0 ||
      syncFilterRef.current !== 'all' ||
      authorsRef.current.length > 0,
    [],
  );
  /** Drop the query, sync filter and authors; they belong to the old context. */
  const resetFilters = useCallback(() => {
    searchQueryRef.current = '';
    setSearchQuery('');
    syncFilterRef.current = 'all';
    setSyncFilter('all');
    authorsRef.current = [];
    setAuthors((prev) => (prev.length > 0 ? [] : prev));
  }, []);

  return {
    searchQuery,
    setSearchQuery: setSearchQueryNow,
    caseSensitive,
    setCaseSensitive,
    syncFilter,
    toggleSyncFilter,
    authors,
    updateAuthors,
    wantsFilteredHistory,
    resetFilters,
  };
}

export type GraphFilters = ReturnType<typeof useGraphFilters>;
