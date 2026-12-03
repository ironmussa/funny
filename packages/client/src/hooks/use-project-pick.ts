import { useCallback } from 'react';

import { useProjectScope } from '@/hooks/use-project-scope';
import { createClientLogger } from '@/lib/client-logger';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

const log = createClientLogger('project-pick');

/** The pick with `id` added, or removed when it was in it. */
export const toggledPick = (projectIds: readonly string[], id: string): string[] =>
  projectIds.includes(id) ? projectIds.filter((other) => other !== id) : [...projectIds, id];

export interface ProjectPick {
  /** The picked projects; none is every project. */
  projectIds: readonly string[];
  /** Whether the quick chats are picked. */
  scratchPicked: boolean;
  /** Picks one project alone, or adds / removes it from the pick with `several`. */
  pickProject: (id: string, several?: boolean) => void;
  /** Picks the quick chats alone, or adds / removes them from the pick with `several`. */
  pickScratch: (several?: boolean) => void;
  /** Picks every project. */
  pickAll: () => void;
}

/**
 * The one way to change the project scope from a picker. The global sidebar's
 * project selector and the command palette (Ctrl+K) are two presentations of
 * this same pick over the same data: a change made in either shows in both.
 */
export function useProjectPick(): ProjectPick {
  const { projectIds, setProjectIds } = useProjectScope();
  const scratchPicked = useSidebarProjectStore((s) => s.scratchPicked);
  const setScratchPicked = useSidebarProjectStore((s) => s.setScratchPicked);

  const pickProject = useCallback(
    (id: string, several = false) => {
      log.info('project_pick.project', { projectId: id, several });
      if (several) {
        setProjectIds(toggledPick(projectIds, id), { push: true });
        return;
      }
      setScratchPicked(false);
      setProjectIds([id], { push: true });
    },
    [projectIds, setProjectIds, setScratchPicked],
  );

  const pickScratch = useCallback(
    (several = false) => {
      log.info('project_pick.scratch', { several });
      if (several) {
        setScratchPicked(!scratchPicked);
        return;
      }
      setScratchPicked(true);
      setProjectIds([], { push: true });
    },
    [scratchPicked, setProjectIds, setScratchPicked],
  );

  const pickAll = useCallback(() => {
    log.info('project_pick.all');
    setScratchPicked(false);
    setProjectIds([], { push: true });
  }, [setProjectIds, setScratchPicked]);

  return { projectIds, scratchPicked, pickProject, pickScratch, pickAll };
}
