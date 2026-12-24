import { afterEach, describe, expect, test, setDefaultTimeout } from 'bun:test';

/**
 * GridToolbar — the grid's controls show at the top of the thread list (the
 * slot `SidebarTopBar` registers), and above the grid while no slot exists.
 */
import { act, screen } from '@testing-library/react';

import { useGridToolbarSlot } from '@/components/live-columns/grid-toolbar-slot';
import { GridToolbar } from '@/components/live-columns/GridToolbar';

import { renderWithProviders } from '../helpers/render';

setDefaultTimeout(60_000);

const noop = () => {};

function renderToolbar() {
  return renderWithProviders(
    <div data-testid="grid-host">
      <GridToolbar
        gridCols={2}
        gridRows={1}
        setGridCols={noop}
        setGridRows={noop}
        onNewColumn={noop}
      />
    </div>,
  );
}

describe('GridToolbar', () => {
  afterEach(() => {
    act(() => useGridToolbarSlot.setState({ element: null }));
    document.querySelectorAll('[data-testid="slot"]').forEach((el) => el.remove());
  });

  test('renders above the grid while the thread list has no slot', () => {
    renderToolbar();
    expect(screen.getByTestId('grid-new-thread')).toHaveAccessibleName();
    expect(screen.getByTestId('grid-new-thread').textContent).toBe('');
    expect(screen.getByTestId('grid-host').contains(screen.getByTestId('grid-toolbar'))).toBe(true);
  });

  test('with a slot, renders the new thread into it and leaves the size to the menu', () => {
    const slot = document.createElement('div');
    slot.dataset.testid = 'slot';
    document.body.append(slot);
    renderToolbar();
    expect(screen.getByTestId('grid-size-picker')).toBeInTheDocument();
    act(() => useGridToolbarSlot.getState().setElement(slot));
    expect(slot.contains(screen.getByTestId('grid-toolbar'))).toBe(true);
    expect(screen.queryByTestId('grid-size-picker')).toBeNull();
  });

  test('offers its size while mounted, and none after', () => {
    const { unmount } = renderToolbar();
    expect(useGridToolbarSlot.getState().size).toMatchObject({ cols: 2, rows: 1 });
    unmount();
    expect(useGridToolbarSlot.getState().size).toBeNull();
  });
});
