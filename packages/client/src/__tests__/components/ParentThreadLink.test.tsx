/** The link to the parent thread in a thread's header. */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { mockT } from '../helpers/mock-i18n';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { useGridThreadOpener } from '@/components/live-columns/grid-thread-opener';
import { ParentThreadLink } from '@/components/thread/header/ProjectHeaderLeftContent';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

function renderLink() {
  seedProjectThreads({ p1: [buildThread({ id: 'parent', projectId: 'p1', title: 'Parent' })] });
  render(
    <MemoryRouter initialEntries={['/start']}>
      <TooltipProvider>
        <ParentThreadLink threadId="parent" />
        <Location />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe('ParentThreadLink', () => {
  beforeEach(() => replaceDataLayer(createDataLayer({ userId: null })));
  afterEach(() => useGridThreadOpener.getState().setOpenInNewColumn(null));

  test('with the grid shown, opens the parent in a new column without navigating', () => {
    const openInNewColumn = mock((_threadId: string) => {});
    useGridThreadOpener.getState().setOpenInNewColumn(openInNewColumn);
    renderLink();

    fireEvent.click(screen.getByTestId('header-back-parent'));

    expect(openInNewColumn.mock.calls).toEqual([['parent']]);
    expect(screen.getByTestId('location').textContent).toBe('/start');
  });

  test('without the grid, goes to the parent thread', () => {
    renderLink();

    fireEvent.click(screen.getByTestId('header-back-parent'));

    expect(screen.getByTestId('location').textContent).toBe('/projects/p1/threads/parent');
  });
});
