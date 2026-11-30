import { afterEach, beforeEach, describe, expect, spyOn, test, vi, mock } from 'bun:test';

import type { Project } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';
import { ok, okAsync } from 'neverthrow';

import { GeneralSettings } from '@/components/GeneralSettings';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { agentTemplatesApi } from '@/lib/api/agent-templates';
import { infraApi } from '@/lib/api/infra';
import { projectsApi } from '@/lib/api/projects';
import { systemApi } from '@/lib/api/system';
import { useProjectStore } from '@/stores/project-store';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

type UpdateProject = ReturnType<typeof useProjectStore.getState>['updateProject'];

const updateProject = vi.fn<UpdateProject>(async () => ok(buildProject({ id: 'p1' })));

function renderWith(project: Partial<Project>) {
  seedProjects([
    buildProject({
      id: 'p1',
      name: 'Proj',
      path: '/repo',
      role: 'owner',
      userId: 'u1',
      ...project,
    }),
  ]);
  useProjectStore.setState({ selectedProjectId: 'p1', updateProject });
  return renderWithProviders(<GeneralSettings />);
}

const pressed = (testId: string) => screen.getByTestId(testId).getAttribute('aria-pressed');

const spies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  updateProject.mockClear();
  // The settings page reads these on mount; keep them off the network.
  spies.push(
    spyOn(infraApi, 'listInfraConnections').mockReturnValue(okAsync({ connections: [] }) as never),
    spyOn(infraApi, 'listSandboxProviders').mockReturnValue(okAsync({ providers: [] }) as never),
    spyOn(infraApi, 'getProjectSandbox').mockReturnValue(okAsync({ settings: null }) as never),
    spyOn(systemApi, 'getAcpModels').mockReturnValue(
      okAsync({ ok: true, models: [], currentModelId: null, discoveredAt: 0 }) as never,
    ),
    spyOn(agentTemplatesApi, 'listAgentTemplates').mockReturnValue(okAsync([]) as never),
    spyOn(projectsApi, 'getMyProjectRole').mockReturnValue(okAsync({ role: 'owner' }) as never),
    spyOn(systemApi, 'getProviders').mockReturnValue(okAsync({}) as never),
    spyOn(projectsApi, 'getWeaveStatus').mockReturnValue(
      okAsync({ installed: false, configured: false }) as never,
    ),
    spyOn(projectsApi, 'listBranches').mockReturnValue(
      okAsync({
        branches: [],
        remoteBranches: [],
        defaultBranch: 'main',
        currentBranch: 'main',
      }) as never,
    ),
  );
});

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe('GeneralSettings — run checks through funny', () => {
  test('is on when the project does not say otherwise, and saves an off', async () => {
    renderWith({});
    await flushAsyncUpdates();
    expect(pressed('settings-redirect-checks-on')).toBe('true');
    fireEvent.click(screen.getByTestId('settings-redirect-checks-off'));
    expect(updateProject).toHaveBeenCalledWith('p1', { redirectChecks: false });
  });

  test('shows off for a project that turned it off, and saves an on', async () => {
    renderWith({ redirectChecks: false });
    await flushAsyncUpdates();
    expect(pressed('settings-redirect-checks-off')).toBe('true');
    fireEvent.click(screen.getByTestId('settings-redirect-checks-on'));
    expect(updateProject).toHaveBeenCalledWith('p1', { redirectChecks: true });
  });
});
