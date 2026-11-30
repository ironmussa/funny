import { describe, expect, mock, test } from 'bun:test';

import { screen } from '@testing-library/react';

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

const renderCell = (initialProjectId?: string) => {
  const onConsumePreset = mock(() => {});
  renderWithProviders(
    <EmptyGridCell
      cellIndex={0}
      onCreated={() => {}}
      onLoadExisting={() => {}}
      initialProjectId={initialProjectId}
      onConsumePreset={onConsumePreset}
      onRequestPickProject={() => {}}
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
