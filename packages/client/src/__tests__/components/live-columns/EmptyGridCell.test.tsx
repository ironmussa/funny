import { describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { renderWithProviders } from '../../helpers/render';

mock.module('@/components/thread/NewThreadInput', () => ({
  NewThreadInput: ({ isScratchOverride }: { isScratchOverride?: boolean }) => (
    <div data-testid="mock-new-thread-input" data-scratch={isScratchOverride ? 'true' : 'false'} />
  ),
}));

const { EmptyGridCell } = await import('@/components/live-columns/EmptyGridCell');

const renderCell = (initialProjectId?: string, onClose?: () => void) =>
  renderWithProviders(
    <EmptyGridCell
      cellIndex={0}
      onCreated={() => {}}
      onLoadExisting={() => {}}
      initialProjectId={initialProjectId}
      onConsumePreset={() => {}}
      onRequestPickProject={() => {}}
      onClose={onClose}
    />,
  );

describe('EmptyGridCell close', () => {
  test('the choices show an X that closes the cell', () => {
    const onClose = mock(() => {});
    renderCell(undefined, onClose);
    fireEvent.click(screen.getByTestId('grid-empty-close-0'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a thread composer shows an X that closes the cell', () => {
    const onClose = mock(() => {});
    renderCell('p1', onClose);
    expect(screen.getByTestId('mock-new-thread-input')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('grid-empty-close-0'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a scratch composer shows an X that closes the cell', () => {
    const onClose = mock(() => {});
    renderCell(undefined, onClose);
    fireEvent.click(screen.getByTestId('grid-empty-new-scratch-0'));
    expect(screen.getByTestId('mock-new-thread-input')).toHaveAttribute('data-scratch', 'true');
    fireEvent.click(screen.getByTestId('grid-empty-close-0'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('a cell that cannot close shows no X', () => {
    renderCell('p1');
    expect(screen.queryByTestId('grid-empty-close-0')).not.toBeInTheDocument();
  });
});
