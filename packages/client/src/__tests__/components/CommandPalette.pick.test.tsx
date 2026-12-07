/**
 * Ctrl+K and the global sidebar's project selector are two presentations of
 * one pick (`useProjectPick`) over one project scope: a pick in the palette is
 * the selector's pick, and the palette marks what the selector has picked.
 */

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import { useLocation } from 'react-router-dom';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { CommandPalette } from '@/components/CommandPalette';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { projectsApi } from '@/lib/api/projects';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

// cmdk scrolls the highlighted choice into view, which the test DOM does not implement.
Element.prototype.scrollIntoView ??= () => {};
// The palette scrolls its list to the top when the search changes.
Element.prototype.scrollTo ??= () => {};

const PROJECTS = [
  buildProject({ id: 'p1', name: 'Alpha' }),
  buildProject({ id: 'p2', name: 'Beta' }),
];

function LocationProbe() {
  const { pathname, search } = useLocation();
  return <span data-testid="location">{pathname + search}</span>;
}

async function renderPalette(route: string) {
  const onOpenChange = mock(() => {});
  renderWithProviders(
    <>
      <CommandPalette open onOpenChange={onOpenChange} />
      <LocationProbe />
    </>,
    { route, threadId: null },
  );
  // The palette's project search answers on a zero-delay timer.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  await flushAsyncUpdates();
  return onOpenChange;
}

describe('CommandPalette project pick', () => {
  let listSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    seedProjects(PROJECTS);
    useSidebarProjectStore.getState().setProjectId(null);
    useSidebarProjectStore.getState().setScratchPicked(false);
    listSpy = spyOn(projectsApi, 'listProjects').mockReturnValue(okAsync(PROJECTS) as never);
  });

  afterEach(() => {
    listSpy.mockRestore();
  });

  test('picking a project is the sidebar pick: the scope narrows to it and the palette closes', async () => {
    const onOpenChange = await renderPalette('/kanban');
    fireEvent.click(screen.getByTestId('command-palette-project-p2'));
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['p2']);
    expect(screen.getByTestId('location')).toHaveTextContent('/kanban?projects=p2');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('Shift adds to the pick and keeps the palette open', async () => {
    useSidebarProjectStore.getState().setProjectIds(['p1']);
    const onOpenChange = await renderPalette('/kanban?projects=p1');
    fireEvent.click(screen.getByTestId('command-palette-project-p2'), { shiftKey: true });
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1', 'p2']);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('marks the sidebar pick, and all projects clears it', async () => {
    useSidebarProjectStore.getState().setProjectIds(['p1']);
    await renderPalette('/kanban?projects=p1');
    expect(screen.getByTestId('command-palette-project-p1')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByTestId('command-palette-project-p2')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    fireEvent.click(screen.getByTestId('command-palette-project-all'));
    expect(useSidebarProjectStore.getState().projectIds).toEqual([]);
    expect(screen.getByTestId('location')).toHaveTextContent('/kanban');
  });

  test('a pick that leaves out the open thread closes it, back to the board', async () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    await renderPalette('/projects/p1/threads/t1?left=factory&panel=review');
    fireEvent.click(screen.getByTestId('command-palette-project-p2'));
    expect(screen.getByTestId('location').textContent).toBe('/factory?projects=p2');
  });

  test('the quick chats come after every project, and Shift adds them', async () => {
    await renderPalette('/kanban');
    const items = screen.getAllByRole('option');
    const scratch = screen.getByTestId('command-palette-project-scratch');
    expect(items.indexOf(scratch)).toBe(
      items.indexOf(screen.getByTestId('command-palette-project-p2')) + 1,
    );
    fireEvent.click(scratch, { shiftKey: true });
    expect(useSidebarProjectStore.getState().scratchPicked).toBe(true);
    expect(scratch).toHaveAttribute('aria-checked', 'true');
  });

  test('shows the name and the path on one line', async () => {
    await renderPalette('/kanban');
    const row = screen.getByTestId('command-palette-project-p1');
    const name = screen.getByText('Alpha');
    // Name and path are siblings in one row, not stacked in a column.
    expect(name.parentElement?.className).not.toContain('flex-col');
    expect(name.parentElement?.childElementCount).toBe(2);
    expect(row).toContainElement(name);
  });

  test("each project's settings open from its icon, without picking it", async () => {
    useSidebarProjectStore.getState().setProjectIds(['p1']);
    const onOpenChange = await renderPalette('/');
    fireEvent.click(screen.getByTestId('command-palette-project-settings-p2'));
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/p2/settings/general');
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1']);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('filtering highlights the first matching project once the search answers', async () => {
    await renderPalette('/kanban');
    listSpy.mockReturnValue(okAsync([PROJECTS[1]]) as never);
    fireEvent.change(screen.getByTestId('command-palette-search'), { target: { value: 'Bet' } });
    // The project search is debounced (250 ms) when there is a query.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await flushAsyncUpdates();
    expect(screen.getByTestId('command-palette-project-p2')).toHaveAttribute(
      'data-selected',
      'true',
    );
  });

  test('adds a project', async () => {
    await renderPalette('/');
    fireEvent.click(screen.getByTestId('command-palette-project-add'));
    expect(screen.getByTestId('location')).toHaveTextContent('/new');
  });
});
