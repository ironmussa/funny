/**
 * `/workflows` asks for a project when the filter holds none or several
 * (openspec `durable-workflow-runs`, D11).
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';

import { mockT } from '../../helpers/mock-i18n';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { WorkflowsProjectPicker } from '@/components/workflows/WorkflowsProjectPicker';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { parseRoute } from '@/hooks/route-parser';
import { decideProjectScopeSync } from '@/lib/project-scope';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

import { renderWithProviders } from '../../helpers/render';

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>;
}

function renderPicker(picked: string[]) {
  seedProjects([
    buildProject({ id: 'p1', name: 'Alpha' }),
    buildProject({ id: 'p2', name: 'Beta' }),
    buildProject({ id: 'p3', name: 'Gamma' }),
  ]);
  useSidebarProjectStore.getState().setProjectIds(picked);
  return renderWithProviders(
    <>
      <WorkflowsProjectPicker />
      <LocationProbe />
    </>,
    { route: '/workflows', threadId: null },
  );
}

const offered = () =>
  screen.getAllByTestId(/^workflows-project-p\d$/).map((item) => item.dataset.testid);

// cmdk scrolls the highlighted choice into view, which the test DOM does not implement.
Element.prototype.scrollIntoView ??= () => {};

describe('WorkflowsProjectPicker', () => {
  beforeEach(() => useSidebarProjectStore.getState().setProjectIds([]));

  test('no project picked: offers every project', () => {
    renderPicker([]);
    expect(offered()).toEqual(['p1', 'p2', 'p3'].map((id) => `workflows-project-${id}`));
  });

  test('several picked: offers them first, and choosing leaves the filter as it is', () => {
    renderPicker(['p2', 'p3']);
    expect(offered()).toEqual(['p2', 'p3', 'p1'].map((id) => `workflows-project-${id}`));
    fireEvent.click(screen.getByTestId('workflows-project-p1'));
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/p1/workflows');
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['p2', 'p3']);
  });

  test("one picked: goes to that project's workflows", () => {
    renderPicker(['p2']);
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/p2/workflows');
  });

  test("a project's workflows page does not move the filter to that project", () => {
    expect(
      decideProjectScopeSync({
        route: parseRoute('/projects/p1/workflows'),
        search: '',
        previousPathProjectId: null,
        storedProjectIds: ['p2', 'p3'],
        knownProjectIds: new Set(['p1', 'p2', 'p3']),
      }),
    ).toEqual({});
  });
});
