import type { Thread } from '@funny/shared';
import { useEffect, useRef, useState } from 'react';

import {
  beginThreadRequest,
  clearThreadSearchResults,
  showThreadSearchResults,
} from '@/data/threads/loaders';
import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { api } from '@/lib/api';

/** Most cached searches kept; the oldest is evicted first. */
const SEARCH_CACHE_LIMIT = 50;

/** How long a search waits for more keystrokes before asking the server. */
const SEARCH_DEBOUNCE_MS = 300;

interface CachedSearch {
  /** threadId → snippet of its first matching message ('' for a title match). */
  matches: Map<string, string>;
  threads: Thread[];
}

const EMPTY_MATCHES = new Map<string, string>();

interface ContentSearchOptions {
  /**
   * Put the matching rows the server returned in the `search` list source, so
   * a list that reads it (`useLoadedThreadsIn(…, { includeSearch })`) shows
   * matches it has not paged in. Only one mounted search should do it.
   */
  showRows?: boolean;
}

/**
 * The server search of thread titles and message content: the matches, and
 * whether a search for the current text is still waiting for its answer.
 */
export function useThreadContentSearchState(
  search: string,
  projectFilter: string | null,
  caseSensitive: boolean,
  { showRows = false }: ContentSearchOptions = {},
) {
  // Stores threadId → snippet so we can display matching text on cards
  const [contentMatches, setContentMatches] = useState<Map<string, string>>(EMPTY_MATCHES);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Cache: key = "query|projectId|cs"
  const [searchCache, setSearchCache] = useState<Map<string, CachedSearch>>(new Map());
  // The last key whose request ended without an answer, so it stops "searching".
  const [failedKey, setFailedKey] = useState('');

  const q = search.trim();
  const cacheKey = q ? `${q}|${projectFilter || ''}|${caseSensitive ? '1' : '0'}` : '';
  const cached = searchCache.get(cacheKey);

  // An empty or already cached search shows its matches during render
  // (react.dev "adjusting state when a prop changes"); others wait for the server.
  useAdjustOnChange([search, cacheKey], () => {
    if (!q) setContentMatches(EMPTY_MATCHES);
    else if (cached) setContentMatches(cached.matches);
  });

  // The list source follows the current text: the cached rows, or none.
  useEffect(() => {
    if (!showRows) return;
    if (!q) clearThreadSearchResults();
    else if (cached) showThreadSearchResults(cached.threads, beginThreadRequest());
  }, [showRows, q, cached]);
  useEffect(() => (showRows ? () => clearThreadSearchResults() : undefined), [showRows]);

  const isCached = cached !== undefined;
  useEffect(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (!q || isCached) return;

    // A search the text moved past is cancelled, so its answer cannot land
    // after (and over) the current one, and the requests do not pile up.
    const controller = new AbortController();
    // Debounce to avoid hammering the server on every keystroke
    searchTimerRef.current = setTimeout(() => {
      const pid = projectFilter || undefined;
      api.searchThreadContent(q, pid, caseSensitive, controller.signal).then((res) => {
        if (controller.signal.aborted) return;
        if (res.isErr()) {
          setFailedKey(cacheKey);
          return;
        }
        const matches = new Map<string, string>();
        const { threadIds, snippets, threads } = res.value;
        for (const id of threadIds) matches.set(id, snippets[id] || '');
        setSearchCache((previous) => {
          const next = new Map(previous).set(cacheKey, { matches, threads });
          // Evict old entries to prevent unbounded growth
          if (next.size > SEARCH_CACHE_LIMIT) next.delete(next.keys().next().value!);
          return next;
        });
        setContentMatches(matches);
      });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
      controller.abort();
    };
    // `search` restarts the debounce on every keystroke, as before.
  }, [search, q, cacheKey, isCached, projectFilter, caseSensitive]);

  const searching = q !== '' && !isCached && failedKey !== cacheKey;
  return { contentMatches, searching };
}

/** The matches of the server search of thread titles and message content. */
export function useThreadContentSearch(
  search: string,
  projectFilter: string | null,
  caseSensitive: boolean,
): Map<string, string> {
  return useThreadContentSearchState(search, projectFilter, caseSensitive).contentMatches;
}
