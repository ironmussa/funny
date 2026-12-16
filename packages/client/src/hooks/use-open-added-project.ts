import { useCallback } from 'react';

import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { addedProjectPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { useUIStore } from '@/stores/ui-store';

/**
 * Lands on a project that was just added (created, initialized or cloned) with
 * the new-thread composer open, so the user can start writing at once. The
 * composer is opened explicitly: the project's page alone shows the "add a
 * project" prompt while the new project is not in the list yet.
 */
export function useOpenAddedProject(): (projectId: string) => void {
  const navigate = useStableNavigate();
  return useCallback(
    (projectId: string) => {
      useUIStore.getState().startNewThread(projectId);
      navigate(buildPath(addedProjectPath(projectId)));
    },
    [navigate],
  );
}
