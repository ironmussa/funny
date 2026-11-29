/**
 * The factory view's filters and layout, kept in its search parameters so a
 * filtered view can be linked, survives a reload and follows back / forward
 * (like the threads view's `?status=` / `?search=`):
 *
 * - `projects` — the project scope (`lib/project-scope.ts`), shared with every
 *   scoped view and written through `useProjectScope`, not here
 * - `status` — run states, comma separated
 * - `lane` — lane names (or `~none` for runs without a lane), comma separated
 * - `search` / `cs=1` — the text filter and its case sensitivity
 * - `active=1` — only runs that have not ended
 * - `view=list|board|analytics` — the layout; without it the view uses the saved one
 *
 * Other parameters (the detail panel's `run`) are left as they are.
 */
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useProjectScope } from '@/hooks/use-project-scope';
import { PROJECTS_PARAM } from '@/lib/project-scope';
import { type FactoryViewLayout, useFactoryViewStore } from '@/stores/factory-view-store';

export interface FactoryViewFilters {
  search: string;
  caseSensitive: boolean;
  states: Set<string>;
  projectIds: Set<string>;
  lanes: Set<string>;
  activeOnly: boolean;
  /** The layout the link names, or null when it names none. */
  layout: FactoryViewLayout | null;
}

export type FactoryViewPatch = Partial<FactoryViewFilters>;

function readList(params: URLSearchParams, key: string): Set<string> {
  return new Set((params.get(key) ?? '').split(',').filter(Boolean));
}

export function parseFactoryViewParams(params: URLSearchParams): FactoryViewFilters {
  const view = params.get('view');
  return {
    search: params.get('search') ?? '',
    caseSensitive: params.get('cs') === '1',
    states: readList(params, 'status'),
    projectIds: readList(params, PROJECTS_PARAM),
    lanes: readList(params, 'lane'),
    activeOnly: params.get('active') === '1',
    layout: view === 'list' || view === 'board' || view === 'analytics' ? view : null,
  };
}

/** The search parameters the filters read, in a fixed order. */
const FILTER_PARAMS = ['search', 'cs', 'status', 'lane', 'active', 'view'] as const;

/**
 * One string per set of filter values: the filter parameters of `params` and
 * the project scope. Equal filters give equal keys, whatever else the URL has.
 */
export function filterParamsKey(params: URLSearchParams, projectIds: readonly string[]): string {
  const query = new URLSearchParams();
  for (const key of FILTER_PARAMS) {
    const value = params.get(key);
    if (value !== null) query.set(key, value);
  }
  query.set(PROJECTS_PARAM, projectIds.join(','));
  return query.toString();
}

function filtersFromKey(key: string): FactoryViewFilters {
  return parseFactoryViewParams(new URLSearchParams(key));
}

function writeValue(next: URLSearchParams, key: string, value: string | null) {
  if (value) next.set(key, value);
  else next.delete(key);
}

/** `current` with the patched filters written, empty ones removed. */
export function applyFactoryViewPatch(
  current: URLSearchParams,
  patch: FactoryViewPatch,
): URLSearchParams {
  const next = new URLSearchParams(current);
  if (patch.search !== undefined) writeValue(next, 'search', patch.search);
  if (patch.caseSensitive !== undefined) writeValue(next, 'cs', patch.caseSensitive ? '1' : null);
  if (patch.states !== undefined) writeValue(next, 'status', [...patch.states].join(','));
  if (patch.lanes !== undefined) writeValue(next, 'lane', [...patch.lanes].join(','));
  if (patch.activeOnly !== undefined) writeValue(next, 'active', patch.activeOnly ? '1' : null);
  if (patch.layout !== undefined) writeValue(next, 'view', patch.layout);
  return next;
}

/**
 * The view's filters from the URL, and one `update` that writes several at
 * once (React Router does not queue updates, so two separate writes in one
 * handler would lose the first). The layout falls back to the saved one, and
 * choosing a layout also saves it for the next visit.
 */
export function useFactoryViewParams() {
  const [params, setParams] = useSearchParams();
  const scope = useProjectScope();
  const savedLayout = useFactoryViewStore((state) => state.layout);
  const saveLayout = useFactoryViewStore((state) => state.setLayout);
  const { projectIds: scopeProjectIds, onScopedView, setProjectIds: setScopeProjectIds } = scope;
  // The project filter is the project scope: the query on the factory's own
  // route, the remembered pick beside a thread. The filters are kept by value:
  // opening or closing a thread beside the board changes the URL but not
  // them, and new filters would build every card of the board again.
  const filtersKey = filterParamsKey(params, scopeProjectIds);
  const filters = useMemo(() => filtersFromKey(filtersKey), [filtersKey]);

  const update = useCallback(
    (patch: FactoryViewPatch) => {
      if (patch.layout) saveLayout(patch.layout);
      if (patch.projectIds === undefined) {
        setParams((current) => applyFactoryViewPatch(current, patch), { replace: true });
        return;
      }
      // The project filter moves the scope: one navigation writes it and the other filters.
      const next = applyFactoryViewPatch(params, patch);
      setScopeProjectIds([...patch.projectIds], { search: next });
      // Beside a thread the scope is not in the URL: only the other filters are written.
      if (!onScopedView) setParams(next, { replace: true });
    },
    [params, setParams, saveLayout, onScopedView, setScopeProjectIds],
  );

  return { filters, layout: filters.layout ?? savedLayout, update };
}
