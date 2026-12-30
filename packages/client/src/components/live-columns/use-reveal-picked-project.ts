import { useCallback } from 'react';

import { SCRATCH_PICK } from '@/components/live-columns/scratch-pick';
import { useProjectScope } from '@/hooks/use-project-scope';
import { createClientLogger } from '@/lib/client-logger';
import { pickWithCreatedThread } from '@/lib/project-scope';

const log = createClientLogger('project-scope');

/**
 * Adds a project picked for a new thread (a grid column, a kanban card) to the
 * project scope, so what the user just placed shows: the scope hides the threads
 * of a project it leaves out. The other picked projects stay. A scratch pick changes nothing (a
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
