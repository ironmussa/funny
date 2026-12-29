/** A thread opened from a board shows in a popup over it, closed like any popup. */
import { describe, expect, test } from 'bun:test';

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router-dom';

import { BoardThreadPopup } from '@/components/BoardThreadPopup';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { renderWithProviders } from '../helpers/render';

function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{`${pathname}${search}`}</output>;
}

function renderPopup(route = '/projects/p/threads/t?left=kanban') {
  renderWithProviders(
    <>
      <BoardThreadPopup>
        <input data-testid="prompt" />
      </BoardThreadPopup>
      <Location />
    </>,
    { route },
  );
}

const location = () => screen.getByTestId('location').textContent;

describe('BoardThreadPopup', () => {
  test('takes the focus, and Escape closes it back to the board', () => {
    renderPopup();
    const popup = screen.getByTestId('board-thread-popup');
    expect(document.activeElement).toBe(popup);
    fireEvent.keyDown(popup, { key: 'Escape' });
    expect(location()).toBe('/kanban');
  });

  test('a click on the board behind closes it, keeping the filters of the board', () => {
    renderPopup('/projects/p/threads/t?left=factory&status=failed&panel=files');
    fireEvent.click(screen.getByTestId('board-thread-popup-backdrop'));
    expect(location()).toBe('/factory?status=failed');
  });

  test('Escape while typing does not close it', () => {
    renderPopup();
    fireEvent.keyDown(screen.getByTestId('prompt'), { key: 'Escape' });
    expect(location()).toBe('/projects/p/threads/t?left=kanban');
  });

  test('Escape closes it while a tooltip of the thread is open', async () => {
    renderWithProviders(
      <>
        <BoardThreadPopup>
          <Tooltip defaultOpen>
            <TooltipTrigger data-testid="trigger">Chip</TooltipTrigger>
            <TooltipContent data-testid="tip">Tip</TooltipContent>
          </Tooltip>
        </BoardThreadPopup>
        <Location />
      </>,
      { route: '/projects/p/threads/t?left=kanban' },
    );
    await waitFor(() => expect(screen.queryByTestId('tip') !== null).toBe(true));
    fireEvent.keyDown(screen.getByTestId('trigger'), { key: 'Escape' });
    expect(location()).toBe('/kanban');
  });
});
