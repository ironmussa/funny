import { describe, expect, mock, test } from 'bun:test';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import { renderWithProviders } from '../../helpers/render';

const calls: string[] = [];
let resolveLoad: () => void = () => {};
mock.module('@/components/live-columns/load-thread-for-column', () => ({
  loadThreadForColumn: (threadId: string) => {
    calls.push(`load:${threadId}`);
    return new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
  },
}));

mock.module('@/components/thread/NewThreadInput', () => ({
  NewThreadInput: ({
    projectIdOverride,
    isScratchOverride,
    onCreated,
    onCreatingChange,
  }: {
    projectIdOverride?: string;
    isScratchOverride?: boolean;
    onCreated?: (id: string) => void | Promise<void>;
    onCreatingChange?: (prompt: string | null) => void;
  }) => (
    <div
      data-testid="mock-new-thread-input"
      data-project={projectIdOverride ?? ''}
      data-scratch={isScratchOverride ? 'true' : 'false'}
    >
      <button data-testid="mock-start-creating" onClick={() => onCreatingChange?.('Hola\nmore')} />
      <button data-testid="mock-created" onClick={() => void onCreated?.('t1')} />
    </div>
  ),
}));

const { EmptyGridCell } = await import('@/components/live-columns/EmptyGridCell');
const { SCRATCH_PICK } = await import('@/components/live-columns/scratch-pick');

const renderCell = (initialProjectId?: string, onClose?: () => void) => {
  const onConsumePreset = mock(() => {});
  renderWithProviders(
    <EmptyGridCell
      cellIndex={0}
      onCreated={(id) => calls.push(`created:${id}`)}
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

describe('EmptyGridCell while the thread is created', () => {
  test.each([
    ['a thread composer', 'p1'],
    ['a scratch composer', SCRATCH_PICK],
  ])('%s looks like the column that replaces it', (_label, preset) => {
    renderCell(preset, () => {});
    expect(screen.queryByTestId('grid-creating-header-0')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mock-start-creating'));

    // A header with the prompt's first line, as the column will show it…
    expect(screen.getByTestId('grid-creating-header-0')).toHaveTextContent('Hola');
    expect(screen.getByTestId('grid-creating-header-0')).not.toHaveTextContent('more');
    // …and none of the empty cell's own chrome.
    expect(screen.queryByTestId('grid-empty-close-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('grid-load-existing-0')).not.toBeInTheDocument();
    expect(screen.getByTestId('grid-empty-cell-0')).toHaveAttribute('data-creating', 'true');
  });

  test('the thread is handed to its column only once its payload is loaded', async () => {
    calls.length = 0;
    renderCell('p1');
    fireEvent.click(screen.getByTestId('mock-created'));
    expect(calls).toEqual(['load:t1']);

    await act(async () => resolveLoad());
    await waitFor(() => expect(calls).toEqual(['load:t1', 'created:t1']));
  });
});
