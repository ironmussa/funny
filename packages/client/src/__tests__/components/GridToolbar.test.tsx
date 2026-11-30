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
    expect(screen.getByTestId('grid-host').contains(screen.getByTestId('grid-toolbar'))).toBe(true);
  });

  test('renders into the thread list slot when it is mounted', () => {
    const slot = document.createElement('div');
    slot.dataset.testid = 'slot';
    document.body.appendChild(slot);
    renderToolbar();
    act(() => useGridToolbarSlot.getState().setElement(slot));
    const toolbar = screen.getByTestId('grid-toolbar');
    expect(slot.contains(toolbar)).toBe(true);
    expect(screen.getByTestId('grid-host').contains(toolbar)).toBe(false);
  });
});
