import { useEffect, useMemo } from 'react';

import { useAllAutomations } from '@/data/automations/hooks';
import { loadAllAutomations } from '@/data/automations/loaders';

/**
 * The automation filter's options: the automations with a run in the list,
 * plus any selected. The rows come from the automations collection, which only
 * the settings screen loads otherwise, so this loads it.
 */
export function useAutomationFilterOptions(
  automationCounts: Record<string, number>,
  automationFilter: ReadonlySet<string>,
  projectNameById: Record<string, string>,
) {
  const automations = useAllAutomations();
  useEffect(() => {
    void loadAllAutomations();
  }, []);
  return useMemo(
    () =>
      automations.flatMap((a) =>
        (automationCounts[a.id] || 0) > 0 || automationFilter.has(a.id)
          ? [{ value: a.id, label: a.name, detail: projectNameById[a.projectId] }]
          : [],
      ),
    [automations, automationCounts, automationFilter, projectNameById],
  );
}
