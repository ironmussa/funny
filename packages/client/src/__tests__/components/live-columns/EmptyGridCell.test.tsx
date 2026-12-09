import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { renderWithProviders } from '../../helpers/render';

mock.module('@/components/thread/NewThreadInput', () => ({
  NewThreadInput: ({
    projectIdOverride,
    isScratchOverride,
  }: {
    projectIdOverride?: string;
    isScratchOverride?: boolean;
  }) => (
    <div
      data-testid="mock-new-thread-input"
      data-project={projectIdOverride ?? ''}
      data-scratch={isScratchOverride ? 'true' : 'false'}
    />
  ),
}));

const { EmptyGridCell } = await import('@/components/live-columns/EmptyGridCell');
const { SCRATCH_PICK } = await import('@/components/live-columns/scratch-pick');
const { useProjectStore } = await import('@/stores/project-store');
const { useUIStore } = await import('@/stores/ui-store');

// The cell selects its project; the real action fetches branches and git status.
const realSelectProject = useProjectStore.getState().selectProject;
const stubSelectProject = () =>
  mock((id: string | null) => {
    useProjectStore.setState({ selectedProjectId: id });
  });
beforeEach(() => {
  useProjectStore.setState({ selectedProjectId: null, selectProject: stubSelectProject() });
  useUIStore.setState({ gridSelectedThreadId: null });
});
afterEach(() => {
  useProjectStore.setState({ selectedProjectId: null, selectProject: realSelectProject });
  useUIStore.setState({ gridSelectedThreadId: null });
});

const renderCell = (initialProjectId?: string, onClose?: () => void) => {
  const onConsumePreset = mock(() => {});
  renderWithProviders(
    <EmptyGridCell
      cellIndex={0}
      onCreated={() => {}}
      onSeeded={() => {}}
      onCreateFailed={() => {}}
      onLoadExisting={() => {}}
      initialProjectId={initialProjectId}
      onConsumePreset={onConsumePreset}
      onRequestPickProject={() => {}}
      onClose={onClose}
    />,
  );
  return { onConsumePreset };
};

describe('EmptyGridCell presets', () => {
  test('no preset: the choices, no compose input', () => {
    renderCell();
    expect(screen.getByTestId('grid-empty-new-0')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-new-thread-input')).not.toBeInTheDocument();
  });

  test('a project preset composes a thread of that project', () => {
    renderCell('p1');
    const input = screen.getByTestId('mock-new-thread-input');
    expect(input).toHaveAttribute('data-project', 'p1');
    expect(input).toHaveAttribute('data-scratch', 'false');
  });

  test('the scratch pads picked compose a scratch thread', () => {
    const { onConsumePreset } = renderCell(SCRATCH_PICK);
    const input = screen.getByTestId('mock-new-thread-input');
    expect(input).toHaveAttribute('data-scratch', 'true');
    expect(input).toHaveAttribute('data-project', '');
    expect(onConsumePreset).toHaveBeenCalled();
  });
});

describe('EmptyGridCell close', () => {
  test.each([
    ['the choices', undefined],
    ['a thread composer', 'p1'],
    ['a scratch composer', SCRATCH_PICK],
  ])('%s shows an X that closes the cell', (_label, preset) => {
    const onClose = mock(() => {});
    renderCell(preset, onClose);
    fireEvent.click(screen.getByTestId('grid-empty-close-0'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a cell that cannot close shows no X', () => {
    renderCell('p1');
    expect(screen.queryByTestId('grid-empty-close-0')).not.toBeInTheDocument();
  });
});

describe('EmptyGridCell focus', () => {
  const focusFrom = (gridThreadId: string, projectId: string) => {
    const selectProject = stubSelectProject();
    useProjectStore.setState({ selectedProjectId: projectId, selectProject });
    useUIStore.setState({ gridSelectedThreadId: gridThreadId });
    return selectProject;
  };

  // Regression: the right pane, terminal and thread list kept the project of
  // the column selected before, not the one the new thread is composed on.
  test('a cell composing on a project takes the focus from the selected column', () => {
    const selectProject = focusFrom('thread-of-p0', 'p0');
    renderCell('p1');
    expect(useUIStore.getState().gridSelectedThreadId).toBeNull();
    expect(selectProject).toHaveBeenCalledWith('p1');
    expect(useProjectStore.getState().selectedProjectId).toBe('p1');
  });

  test('clicking a composing cell takes the focus back', () => {
    renderCell('p1');
    const selectProject = focusFrom('thread-of-p0', 'p0');
    fireEvent.pointerDown(screen.getByTestId('mock-new-thread-input'));
    expect(useUIStore.getState().gridSelectedThreadId).toBeNull();
    expect(selectProject).toHaveBeenCalledWith('p1');
  });

  test('a cell composing a quick chat takes the focus and selects no project', () => {
    const selectProject = focusFrom('thread-of-p0', 'p0');
    renderCell(SCRATCH_PICK);
    expect(useUIStore.getState().gridSelectedThreadId).toBeNull();
    expect(selectProject).toHaveBeenCalledWith(null);
    expect(useProjectStore.getState().selectedProjectId).toBeNull();
  });
});
