import { useCallback } from 'react';

import { SCRATCH_PICK } from '@/components/live-columns/scratch-pick';
import { useProjectScope } from '@/hooks/use-project-scope';
import { createClientLogger } from '@/lib/client-logger';
import { pickWithCreatedThread } from '@/lib/project-scope';

const log = createClientLogger('LiveColumnsView');

/**
 * Adds a project picked for a grid column to the project scope, so the column
 * the user just placed shows: the scope hides a column whose project it leaves
 * out. The other picked projects stay. A scratch pick changes nothing (a
 * scratch column always shows).
 */
export function useRevealPickedProject(): (projectId: string) => void {
  const { projectIds, setProjectIds } = useProjectScope();
  return useCallback(
    (projectId: string) => {
      if (projectId === SCRATCH_PICK) return;
      const next = pickWithCreatedThread(projectIds, projectId);
      if (!next) return;
      log.info({ projectId }, 'picked project added to the scope');
      setProjectIds(next);
    },
    [projectIds, setProjectIds],
  );
}
