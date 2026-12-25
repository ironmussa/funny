import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { AddThreadButton } from '@/components/kanban/AddThreadButton';
import { buildProject, seedProjects } from '@/data/projects/testing';

import { renderWithProviders } from '../../helpers/render';

const alpha = buildProject({ id: 'p1', name: 'Alpha', path: '/repo/alpha' });
const beta = buildProject({ id: 'p2', name: 'Beta', path: '/repo/beta' });
const outOfScope = buildProject({ id: 'p3', name: 'Gamma', path: '/repo/gamma' });

describe('AddThreadButton', () => {
  beforeEach(() => {
    // cmdk scrolls the selected item into view; happy-dom has no scrollIntoView.
    Element.prototype.scrollIntoView ??= () => {};
    seedProjects([alpha, beta, outOfScope]);
  });

  test("opens the grid's project picker with the board's projects only", () => {
    const onSelect = mock(() => {});
    renderWithProviders(<AddThreadButton projects={[alpha, beta]} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId('kanban-add-thread'));

    expect(screen.getByRole('dialog')).toContainElement(screen.getByTestId('grid-project-pick-p1'));
    expect(screen.queryByTestId('grid-project-pick-p3')).toBeNull();
    expect(screen.queryByTestId('grid-project-pick-scratch')).toBeNull();

    fireEvent.click(screen.getByTestId('grid-project-pick-p2'));
    expect(onSelect).toHaveBeenCalledWith('p2');
  });

  test('with one project it asks nothing', () => {
    const onSelect = mock(() => {});
    renderWithProviders(<AddThreadButton projectId="p1" projects={[alpha]} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId('kanban-add-thread'));
    expect(onSelect).toHaveBeenCalledWith('p1');
    expect(screen.queryByTestId('grid-project-picker-search')).toBeNull();
  });
});
