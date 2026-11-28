/**
 * The factory view's filters and layout, kept in its search parameters so a
 * filtered view can be linked, survives a reload and follows back / forward
 * (like the threads view's `?project=` / `?status=` / `?search=`):
 *
 * - `project` — project ids, comma separated, only for a filter on SEVERAL
 *   projects. One project is the project scope and goes in the path
 *   (`/projects/<id>/factory`, `lib/project-scope.ts`).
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
    projectIds: readList(params, 'project'),
    lanes: readList(params, 'lane'),
    activeOnly: params.get('active') === '1',
    layout: view === 'list' || view === 'board' || view === 'analytics' ? view : null,
  };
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
  if (patch.projectIds !== undefined) writeValue(next, 'project', [...patch.projectIds].join(','));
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
  const { projectId: scopeProjectId, onScopedView, setProjectId: setScopeProjectId } = scope;
  const filters = useMemo(() => {
    const parsed = parseFactoryViewParams(params);
    // One project is the scope (the path); several are this view's own filter.
    if (parsed.projectIds.size > 1 || !scopeProjectId) return parsed;
    return { ...parsed, projectIds: new Set([scopeProjectId]) };
  }, [params, scopeProjectId]);

  const update = useCallback(
    (patch: FactoryViewPatch) => {
      if (patch.layout) saveLayout(patch.layout);
      if (patch.projectIds === undefined) {
        setParams((current) => applyFactoryViewPatch(current, patch), { replace: true });
        return;
      }
      // The project filter moves the scope: one navigation writes the path and the other filters.
      const next = applyFactoryViewPatch(params, patch);
      const single = patch.projectIds.size === 1 ? [...patch.projectIds][0]! : null;
      if (patch.projectIds.size <= 1) next.delete('project');
      setScopeProjectId(single, { search: next });
      // Beside a thread the path is the thread's: only the query can change.
      if (!onScopedView) setParams(next, { replace: true });
    },
    [params, setParams, saveLayout, onScopedView, setScopeProjectId],
  );

  return { filters, layout: filters.layout ?? savedLayout, update };
}
