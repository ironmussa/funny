import { afterEach, describe, expect, mock, test } from 'bun:test';

import {
  showThreadInGrid,
  takePendingGridOpen,
  useGridThreadOpener,
} from '@/components/live-columns/grid-thread-opener';
import { useUIStore } from '@/stores/ui-store';

afterEach(() => {
  useGridThreadOpener.getState().setOpen(null);
  takePendingGridOpen();
  useUIStore.setState({ testRunnerOpen: false, gridSelectedThreadId: null });
});

describe('showThreadInGrid', () => {
  test('with the grid shown, opens (selects and flashes) the thread there without navigating', () => {
    const open = mock((_threadId: string) => {});
    useGridThreadOpener.getState().setOpen(open);
    const navigate = mock((_path: string) => {});

    showThreadInGrid('t1', navigate);

    expect(open).toHaveBeenCalledWith('t1');
    expect(navigate).not.toHaveBeenCalled();
    expect(takePendingGridOpen()).toBeNull();
  });

  test('from another view, opens the grid and leaves the thread for it to open on mount', () => {
    useUIStore.setState({ testRunnerOpen: true });
    const navigate = mock((_path: string) => {});

    showThreadInGrid('t2', navigate);

    // The grid opens by its URL alone; the tests it replaces close.
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/threads');
    expect(useUIStore.getState().testRunnerOpen).toBe(false);
    expect(useUIStore.getState().gridSelectedThreadId).toBe('t2');
    expect(takePendingGridOpen()).toBe('t2');
    // Taken once: a later grid mount does not reopen it.
    expect(takePendingGridOpen()).toBeNull();
  });
});
