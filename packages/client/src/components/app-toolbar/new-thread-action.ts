import { useEffect } from 'react';
import { create } from 'zustand';

import { useStableCallback } from '@/hooks/use-stable-callback';
import { useViewSwitch } from '@/hooks/use-view-switch';

/**
 * What the app toolbar's new-thread button does, and the thread list's one on a
 * project, which names the project. The button is the same in every view; a view that starts threads in place (the grid in a new column,
 * the kanban board in its backlog) registers how while it is shown. From any
 * other view the button opens the grid, which then starts the thread.
 */
interface NewThreadActionState {
  /** The shown view's own way to start a thread, on the project when one is named; null when it has none. */
  run: ((projectId?: string) => void) | null;
  /** The button was pressed in a view without one: the grid starts the thread once it is shown. */
  waitingForGrid: boolean;
  /** The project that press named, if any. */
  waitingProjectId?: string;
}

export const useNewThreadAction = create<NewThreadActionState>()(() => ({
  run: null,
  waitingForGrid: false,
}));

/** Registers the shown view's way to start a thread. `grid`: it also takes a press made in another view. */
export function useNewThreadActionRegistration(
  action: (projectId?: string) => void,
  { grid = false }: { grid?: boolean } = {},
): void {
  const run = useStableCallback(action);
  useEffect(() => {
    useNewThreadAction.setState({ run });
    if (grid && useNewThreadAction.getState().waitingForGrid) {
      const projectId = useNewThreadAction.getState().waitingProjectId;
      useNewThreadAction.setState({ waitingForGrid: false, waitingProjectId: undefined });
      run(projectId);
    }
    return () => {
      // Another view may have registered its own already.
      if (useNewThreadAction.getState().run === run) useNewThreadAction.setState({ run: null });
    };
  }, [run, grid]);
}

/** Starts a thread the way the shown view does, or in the grid; on `projectId`, or on one the user picks. */
export function useStartNewThread(): (projectId?: string) => void {
  const { open } = useViewSwitch();
  return (projectId) => {
    const { run } = useNewThreadAction.getState();
    if (run) {
      run(projectId);
      return;
    }
    useNewThreadAction.setState({ waitingForGrid: true, waitingProjectId: projectId });
    open('grid');
  };
}
