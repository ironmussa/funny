import { beforeEach, describe, expect, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { seedProjects } from '@/data/projects/testing';
import { buildThread, withThreadIndex } from '@/data/threads/testing';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

/** The hooks read whether the grid is shown from the URL (`/threads`). */
function at(route: string) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
  );
}

describe('use-right-pane-target', () => {
  beforeEach(() => {
    useUIStore.setState({
      gridSelectedThreadId: null,
    });
    seedProjects([]);
    useProjectStore.setState({ selectedProjectId: null });
    useThreadStore.setState(
      withThreadIndex({
        threadsById: {},
        threadIdsByProject: {},
        scratchThreadIds: [],
        sharedThreadIds: [],
        selectedThreadId: null,
        threadDataById: {},
        activeThread: null,
      }),
    );
  });

  test("uses the grid-selected thread's project while heavy thread data is still unloaded", () => {
    useUIStore.setState({
      gridSelectedThreadId: 't1',
    });
    useProjectStore.setState({ selectedProjectId: 'stale-project' });
    useThreadStore.setState(
      withThreadIndex({
        threadsById: {
          t1: buildThread({ id: 't1', projectId: 'p1', title: 't1', status: 'idle' }),
          t2: buildThread({ id: 't2', projectId: 'p2', title: 't2', status: 'idle' }),
        },
        threadIdsByProject: {
          p1: ['t1'],
          p2: ['t2'],
        },
        threadDataById: {},
      }),
    );

    const { result } = renderHook(() => useRightPaneProjectId(), { wrapper: at('/threads') });

    expect(result.current).toBe('p1');

    act(() => {
      useUIStore.getState().setGridSelectedThreadId('t2');
    });

    expect(result.current).toBe('p2');
  });

  test('falls back to the selected project with no thread focused, never the last thread', () => {
    useUIStore.setState({
      gridSelectedThreadId: 't1',
    });
    useProjectStore.setState({ selectedProjectId: 'p-selected' });
    useThreadStore.setState({ selectedThreadId: 't-last' });

    const { result } = renderHook(() => useRightPaneProjectId(), { wrapper: at('/') });

    expect(result.current).toBe('p-selected');
  });
});
