import { useEffect } from 'react';
import { create } from 'zustand';

import { useStableCallback } from '@/hooks/use-stable-callback';

/**
 * What the app toolbar's new-thread button does. The button is the same in
 * every view; a view that starts threads in place (the grid in a new column,
 * the kanban board in its backlog) registers how while it is shown. From any
 * other view the button opens the grid, which then starts the thread.
 */
interface NewThreadActionState {
  /** The shown view's own way to start a thread; null when it has none. */
  run: (() => void) | null;
  /** The button was pressed in a view without one: the grid starts the thread once it is shown. */
  waitingForGrid: boolean;
}

export const useNewThreadAction = create<NewThreadActionState>()(() => ({
  run: null,
  waitingForGrid: false,
}));

/** Registers the shown view's way to start a thread. `grid`: it also takes a press made in another view. */
export function useNewThreadActionRegistration(
  action: () => void,
  { grid = false }: { grid?: boolean } = {},
): void {
  const run = useStableCallback(action);
  useEffect(() => {
    useNewThreadAction.setState({ run });
    if (grid && useNewThreadAction.getState().waitingForGrid) {
      useNewThreadAction.setState({ waitingForGrid: false });
      run();
    }
    return () => {
      // Another view may have registered its own already.
      if (useNewThreadAction.getState().run === run) useNewThreadAction.setState({ run: null });
    };
  }, [run, grid]);
}
