import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import '@/i18n/config';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { ProjectSettingsView } from '@/components/mobile/ProjectSettingsView';
import { projectRoleQuery } from '@/data/projects/role';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { getDataLayer } from '@/data/runtime';
import { useProjectStore } from '@/stores/project-store';

import { flushAsyncUpdates } from '../helpers/render';

// Mobile project settings: the list shows every project option, tapping one
// drills into its page, and Back returns to the list (not out of settings).

mock.module('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: any) => any) => selector({ user: { id: 'u1', role: 'user' } }),
}));

// Render each settings page as a marker so we can assert which one is shown,
// without pulling in Monaco / heavy panels.
mock.module('@/components/settings/SettingsPageContent', () => ({
  SettingsPageContent: ({ page }: { page: string }) => (
    <div data-testid="settings-page-content" data-page={page} />
  ),
}));

beforeEach(() => {
  seedProjects([buildProject({ id: 'p1', name: 'Proj', role: 'owner', userId: 'u1' })]);
  useProjectStore.setState({ selectedProjectId: null });
});

describe('ProjectSettingsView — list → detail → back', () => {
  test('points the project store at the project on mount', async () => {
    render(
      <MemoryRouter>
        <ProjectSettingsView projectId="p1" onBack={() => {}} />
      </MemoryRouter>,
    );
    await flushAsyncUpdates();
    expect(useProjectStore.getState().selectedProjectId).toBe('p1');
  });

  test('lists project options and drills into a page, then back', async () => {
    const onBack = vi.fn();
    render(
      <MemoryRouter initialEntries={['/acme/projects/p1?view=settings']}>
        <ProjectSettingsView projectId="p1" onBack={onBack} />
        <Location />
      </MemoryRouter>,
    );

    await flushAsyncUpdates();

    // The list shows multiple options (general, mcp-server, …).
    expect(screen.getByTestId('mobile-settings-nav-general')).toBeTruthy();
    expect(screen.getByTestId('mobile-settings-nav-mcp-server')).toBeTruthy();

    // Drill into MCP Server.
    fireEvent.click(screen.getByTestId('mobile-settings-nav-mcp-server'));
    const content = screen.getByTestId('settings-page-content');
    expect(content.getAttribute('data-page')).toBe('mcp-server');

    expect(screen.getByTestId('location').textContent).toBe(
      '/acme/projects/p1/settings/mcp-server',
    );

    // Back returns to the list — onBack (exit settings) is NOT called.
    fireEvent.click(screen.getByTestId('mobile-project-settings-page-back'));
    expect(screen.getByTestId('mobile-settings-nav-general')).toBeTruthy();
    expect(screen.queryByTestId('settings-page-content')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    expect(screen.getByTestId('location').textContent).toBe('/acme/projects/p1?view=settings');

    // Back from the list exits settings.
    fireEvent.click(screen.getByTestId('mobile-project-settings-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

function Location() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

test('opens a settings subsection directly from its URL', async () => {
  render(
    <MemoryRouter initialEntries={['/projects/p1/settings/mcp-server']}>
      <ProjectSettingsView projectId="p1" onBack={() => {}} />
    </MemoryRouter>,
  );
  await flushAsyncUpdates();
  expect(screen.getByTestId('settings-page-content')).toHaveAttribute('data-page', 'mcp-server');
});

test.each([
  ['contributor', true],
  ['viewer', false],
] as const)('offers a %s their sandbox page: %s', async (role, offered) => {
  seedProjects([buildProject({ id: 'p1', name: 'Proj', role: 'member', userId: 'someone-else' })]);
  getDataLayer().queryClient.setQueryData(projectRoleQuery('p1').queryKey, role);
  render(
    <MemoryRouter initialEntries={['/projects/p1?view=settings']}>
      <ProjectSettingsView projectId="p1" onBack={() => {}} />
    </MemoryRouter>,
  );
  await flushAsyncUpdates();
  // General, where desktop keeps these settings, is for the project's admins.
  expect(screen.queryByTestId('mobile-settings-nav-general')).toBeNull();
  const entry = screen.queryByTestId('mobile-settings-nav-sandbox');
  expect(entry !== null).toBe(offered);
  if (!entry) return;
  fireEvent.click(entry);
  expect(screen.getByTestId('settings-page-content')).toHaveAttribute('data-page', 'sandbox');
});

test('searches the settings inside the pages, and those of funny', async () => {
  render(
    <MemoryRouter initialEntries={['/acme/projects/p1?view=settings']}>
      <ProjectSettingsView projectId="p1" onBack={() => {}} />
      <Location />
    </MemoryRouter>,
  );
  await flushAsyncUpdates();
  fireEvent.change(screen.getByTestId('mobile-settings-search'), {
    target: { value: 'sandbox size' },
  });
  expect(screen.queryByTestId('mobile-settings-nav-hooks')).toBeNull();
  fireEvent.click(screen.getByTestId('mobile-settings-result-project-general.sandbox-size'));
  expect(screen.getByTestId('settings-page-content')).toHaveAttribute('data-page', 'general');

  // The search is still there on the way back.
  fireEvent.click(screen.getByTestId('mobile-project-settings-page-back'));
  expect(screen.getByTestId('mobile-settings-search')).toHaveValue('sandbox size');

  fireEvent.change(screen.getByTestId('mobile-settings-search'), {
    target: { value: 'font size' },
  });
  fireEvent.click(screen.getByTestId('settings-filter-cross-hint'));
  expect(screen.getByTestId('location')).toHaveTextContent('/acme/preferences/appearance');
  await flushAsyncUpdates();
});
