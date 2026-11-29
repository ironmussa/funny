export interface SearchParamOverrides {
  project?: string | null;
  search?: string;
  cs?: boolean;
}

interface CurrentFilters {
  projectFilter: string | null;
  search: string;
  caseSensitive: boolean;
}

/**
 * The current params with search / case overridden; every other param (the
 * filters, returnThread, highlight) is kept. The project is not a param: it is
 * the project scope, written by `useProjectScope`. `overrides.project` only says that it
 * changes, which drops `returnThread`.
 */
export function buildAllThreadsSearchParams(
  searchParams: URLSearchParams,
  { projectFilter, search, caseSensitive }: CurrentFilters,
  overrides?: SearchParamOverrides,
): URLSearchParams {
  const params = new URLSearchParams(searchParams);
  const proj = overrides?.project !== undefined ? overrides.project : projectFilter;
  params.delete('project');
  // Text search lives in the URL so back-navigation from a thread (and
  // browser back/forward) restores the query.
  const q = overrides?.search !== undefined ? overrides.search : search;
  if (q.trim()) params.set('search', q);
  else params.delete('search');
  const cs = overrides?.cs !== undefined ? overrides.cs : caseSensitive;
  if (cs) params.set('cs', '1');
  else params.delete('cs');
  if (proj !== projectFilter) params.delete('returnThread');
  return params;
}
