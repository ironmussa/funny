import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { renderHook } from '@testing-library/react';

import {
  useNewThreadAction,
  useNewThreadActionRegistration,
} from '@/components/app-toolbar/new-thread-action';

const current = () => useNewThreadAction.getState();

describe('useNewThreadActionRegistration', () => {
  beforeEach(() => useNewThreadAction.setState({ run: null, waitingForGrid: false }));

  test('a view offers its action while it is shown', () => {
    const action = mock(() => {});
    const { unmount } = renderHook(() => useNewThreadActionRegistration(action));
    expect(action).not.toHaveBeenCalled();
    current().run?.();
    expect(action).toHaveBeenCalledTimes(1);
    unmount();
    expect(current().run).toBeNull();
  });

  test('only the grid takes a press made in another view, once', () => {
    useNewThreadAction.setState({ waitingForGrid: true });
    const board = mock(() => {});
    renderHook(() => useNewThreadActionRegistration(board)).unmount();
    expect(board).not.toHaveBeenCalled();

    const grid = mock(() => {});
    renderHook(() => useNewThreadActionRegistration(grid, { grid: true })).unmount();
    renderHook(() => useNewThreadActionRegistration(grid, { grid: true }));
    expect(grid).toHaveBeenCalledTimes(1);
  });

  test('the grid starts a waiting press on the project it named, once', () => {
    useNewThreadAction.setState({ waitingForGrid: true, waitingProjectId: 'p1' });
    const grid = mock((_projectId?: string) => {});
    renderHook(() => useNewThreadActionRegistration(grid, { grid: true }));
    expect(grid).toHaveBeenCalledWith('p1');
    expect(current().waitingProjectId).toBeUndefined();
  });

  test('a view that leaves late does not drop the next one', () => {
    const first = renderHook(() => useNewThreadActionRegistration(() => {}));
    const next = mock(() => {});
    renderHook(() => useNewThreadActionRegistration(next));
    first.unmount();
    current().run?.();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
