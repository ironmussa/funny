import { beforeEach, describe, expect, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { ProjectPickerDialog } from '@/components/live-columns/ProjectPickerDialog';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

import { renderWithProviders } from '../../helpers/render';

const renderPicker = (preselectedThreadId?: string | null) =>
  renderWithProviders(
    <ProjectPickerDialog
      open
      onOpenChange={() => {}}
      onSelect={() => {}}
      preselectedThreadId={preselectedThreadId}
    />,
  );

describe('ProjectPickerDialog preselection', () => {
  beforeEach(() => {
    // cmdk scrolls the selected item into view; happy-dom has no scrollIntoView.
    Element.prototype.scrollIntoView ??= () => {};
    seedProjects([
      buildProject({ id: 'p1', name: 'Alpha', path: '/repo/alpha' }),
      buildProject({ id: 'p2', name: 'Beta', path: '/repo/beta' }),
    ]);
    seedProjectThreads({ p2: [buildThread({ id: 't2', projectId: 'p2' })] });
  });

  test("opens on the given thread's project (Alt+Shift+N from a thread of that project)", () => {
    renderPicker('t2');
    expect(screen.getByTestId('grid-project-pick-p2')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('grid-project-pick-p1')).toHaveAttribute('data-selected', 'false');
  });

  test('without one, the first project is highlighted', () => {
    renderPicker(null);
    expect(screen.getByTestId('grid-project-pick-p1')).toHaveAttribute('data-selected', 'true');
  });
});
