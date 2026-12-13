/**
 * Ctrl+K is the project filter, the same window the filter button of each
 * view's header opens: one pick (`useProjectPick`) over one project scope. A
 * click adds or removes a project and keeps it open, so several are picked in
 * one go; the pick applies when it closes. It only filters: no settings, no
 * "add project".
 */

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import { useState } from 'react';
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

/** The palette as OverlayDialogs holds it, with a button that closes it like Ctrl+K. */
function PaletteHost({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [open, setOpen] = useState(true);
  const change = (next: boolean) => {
    onOpenChange(next);
    setOpen(next);
  };
  return (
    <>
      {open && <CommandPalette open onOpenChange={change} />}
      <button type="button" data-testid="close-palette" onClick={() => setOpen(false)} />
    </>
  );
}

const closePalette = () => fireEvent.click(screen.getByTestId('close-palette'));

async function renderPalette(route: string) {
  const onOpenChange = mock((_open: boolean) => {});
  renderWithProviders(
    <>
      <PaletteHost onOpenChange={onOpenChange} />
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

  test('clicks add projects to a draft, applied when the palette closes', async () => {
    const onOpenChange = await renderPalette('/kanban');
    fireEvent.click(screen.getByTestId('command-palette-project-p2'));
    fireEvent.click(screen.getByTestId('command-palette-project-p1'));
    expect(screen.getByTestId('command-palette-project-p1')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // Nothing behind the palette changes while it is open.
    expect(useSidebarProjectStore.getState().projectIds).toEqual([]);
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/kanban$/);
    expect(onOpenChange).not.toHaveBeenCalled();

    closePalette();
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['p2', 'p1']);
    expect(decodeURIComponent(screen.getByTestId('location').textContent ?? '')).toBe(
      '/kanban?projects=p2,p1',
    );
  });

  test('a click on a picked project removes it, and Clear picks every project', async () => {
    useSidebarProjectStore.getState().setProjectIds(['p1', 'p2']);
    const onOpenChange = await renderPalette('/kanban?projects=p1,p2');
    fireEvent.click(screen.getByTestId('command-palette-project-p1'));
    expect(screen.getByTestId('command-palette-project-p1')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    fireEvent.click(screen.getByTestId('command-palette-clear'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(useSidebarProjectStore.getState().projectIds).toEqual([]);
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
    useSidebarProjectStore.getState().setProjectIds(['p1', 'p2']);
    await renderPalette('/projects/p1/threads/t1?left=factory&panel=review');
    fireEvent.click(screen.getByTestId('command-palette-project-p1'));
    expect(screen.getByTestId('location').textContent).toBe(
      '/projects/p1/threads/t1?left=factory&panel=review',
    );
    closePalette();
    expect(screen.getByTestId('location').textContent).toBe('/factory?projects=p2');
  });

  test('closing without a change leaves the pick and the location alone', async () => {
    useSidebarProjectStore.getState().setProjectIds(['p1']);
    await renderPalette('/kanban?projects=p1');
    closePalette();
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1']);
    expect(screen.getByTestId('location')).toHaveTextContent('/kanban?projects=p1');
  });

  test('the quick chats come after every project, and a click adds them', async () => {
    await renderPalette('/kanban');
    const items = screen.getAllByRole('option');
    const scratch = screen.getByTestId('command-palette-project-scratch');
    expect(items.indexOf(scratch)).toBe(
      items.indexOf(screen.getByTestId('command-palette-project-p2')) + 1,
    );
    fireEvent.click(scratch);
    expect(scratch).toHaveAttribute('aria-checked', 'true');
    closePalette();
    expect(useSidebarProjectStore.getState().scratchPicked).toBe(true);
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

  test('only filters: no project settings and no add project', async () => {
    await renderPalette('/');
    expect(screen.queryByTestId('command-palette-project-settings-p1')).toBeNull();
    expect(screen.queryByTestId('command-palette-project-add')).toBeNull();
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
});
