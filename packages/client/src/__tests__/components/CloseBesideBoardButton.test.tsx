import { afterEach, describe, expect, test } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';

import { CloseBesideBoardButton } from '@/components/thread/header/CloseBesideBoardButton';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

import { renderWithProviders } from '../helpers/render';

function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{`${pathname}${search}`}</output>;
}

function renderAt(route: string) {
  return renderWithProviders(
    <>
      <CloseBesideBoardButton />
      <Location />
    </>,
    { route },
  );
}

afterEach(() => {
  // The button is still mounted: the store write is a React update.
  act(() => useSidebarProjectStore.getState().setProjectId(null));
});

describe('CloseBesideBoardButton', () => {
  test('closes a thread beside the kanban board back to the board of the picked project', () => {
    useSidebarProjectStore.getState().setProjectId('p');
    renderAt('/projects/p/threads/t?left=kanban');
    fireEvent.click(screen.getByTestId('thread-close-beside-board'));
    expect(screen.getByTestId('location').textContent).toBe('/kanban?projects=p');
  });

  test('keeps several picked projects', () => {
    useSidebarProjectStore.getState().setProjectIds(['p', 'q']);
    renderAt('/projects/p/threads/t?left=kanban');
    fireEvent.click(screen.getByTestId('thread-close-beside-board'));
    expect(screen.getByTestId('location').textContent).toBe('/kanban?projects=p%2Cq');
  });

  test('goes back to every project when no project is picked', () => {
    renderAt('/projects/p/threads/t?left=factory');
    fireEvent.click(screen.getByTestId('thread-close-beside-board'));
    expect(screen.getByTestId('location').textContent).toBe('/factory');
  });

  test('is not shown beside the thread list', () => {
    renderAt('/projects/p/threads/t');
    expect(screen.queryByTestId('thread-close-beside-board')).toBeNull();
  });

  test('is not shown beside the inbox, which always shows a run', () => {
    renderAt('/projects/p/threads/t?left=inbox');
    expect(screen.queryByTestId('thread-close-beside-board')).toBeNull();
  });

  test('is not shown on a board that fills the window', () => {
    renderAt('/projects/p/inbox');
    expect(screen.queryByTestId('thread-close-beside-board')).toBeNull();
  });
});
