import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { ProjectRunnerSettingsResponse, RunnerInfo } from '@funny/shared/runner-protocol';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { expectInstance } from '../helpers/builders-components';
import { mockT } from '../helpers/mock-i18n';

const mockGet = (() => vi.fn())();
const mockUpdate = (() => vi.fn())();
const mockSetGeneral = (() => vi.fn())();

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

mock.module('@/lib/api', () => ({
  api: {
    getProjectRunnerSettings: mockGet,
    updateProjectRunnerSettings: mockUpdate,
    setGeneralRunner: mockSetGeneral,
  },
}));

import { ProjectRunnerSettings } from '@/components/settings/ProjectRunnerSettings';
import { buildProject, withProjects } from '@/data/projects/testing';
import { useProjectStore } from '@/stores/project-store';

function runner(runnerId: string, online = true): RunnerInfo {
  return {
    runnerId,
    name: runnerId,
    hostname: runnerId,
    os: 'linux',
    status: online ? 'online' : 'offline',
    role: 'general',
    activeThreadCount: 0,
    assignedProjectIds: [],
    registeredAt: '',
    lastHeartbeatAt: '',
  };
}

function settings(overrides: Partial<ProjectRunnerSettingsResponse> = {}) {
  return {
    projectId: 'p1',
    dedicatedRunnerId: 'laptop',
    hasGithubToken: false,
    generalRunnerId: 'laptop',
    runners: [runner('laptop'), runner('rx')],
    ...overrides,
  } satisfies ProjectRunnerSettingsResponse;
}

describe('ProjectRunnerSettings', () => {
  beforeEach(() => {
    for (const m of [mockGet, mockUpdate, mockSetGeneral]) m.mockReset();
    useProjectStore.setState(
      withProjects({
        projects: [buildProject({ id: 'p1', name: 'P1' })],
        selectedProjectId: 'p1',
      }),
    );
  });

  test('shows the runner of the project and the default one by name, with no warning', async () => {
    mockGet.mockReturnValue(okAsync(settings()));
    render(<ProjectRunnerSettings />);
    expect(await screen.findByTestId('project-runner-select')).toHaveTextContent('laptop');
    expect(screen.getByTestId('project-runner-default-select')).toHaveTextContent('laptop');
    expect(mockGet).toHaveBeenCalledWith('p1');
    expect(screen.queryByTestId('project-runner-missing-alert')).not.toBeInTheDocument();
    expect(screen.queryByTestId('project-runner-offline-alert')).not.toBeInTheDocument();
    expect(screen.queryByTestId('project-runner-personal-token-warning')).not.toBeInTheDocument();
  });

  test('a runner that is offline and not the default one, using the personal token', async () => {
    mockGet.mockReturnValue(
      okAsync(
        settings({ dedicatedRunnerId: 'rx', runners: [runner('laptop'), runner('rx', false)] }),
      ),
    );
    render(<ProjectRunnerSettings />);
    expect(await screen.findByTestId('project-runner-offline-alert')).toBeInTheDocument();
    expect(screen.getByTestId('project-runner-personal-token-warning')).toBeInTheDocument();
  });

  test('a project without a runner asks for one', async () => {
    mockGet.mockReturnValue(okAsync(settings({ dedicatedRunnerId: null, generalRunnerId: null })));
    render(<ProjectRunnerSettings />);
    expect(await screen.findByTestId('project-runner-missing-alert')).toBeInTheDocument();
    expect(screen.getByTestId('project-runner-select')).toHaveTextContent('Choose a runner');
  });

  test('saving a project GitHub token sends it once and clears the input', async () => {
    mockGet.mockReturnValue(okAsync(settings()));
    mockUpdate.mockReturnValue(okAsync(settings({ hasGithubToken: true })));
    render(<ProjectRunnerSettings />);
    const input = await screen.findByTestId('project-runner-github-token');
    fireEvent.change(input, { target: { value: 'ghp_x' } });
    fireEvent.click(screen.getByTestId('project-runner-github-token-save'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('p1', { githubToken: 'ghp_x' }));
    await waitFor(() => expect(expectInstance(input, HTMLInputElement).value).toBe(''));
    expect(screen.getByTestId('project-runner-github-token-clear')).toBeInTheDocument();
  });
});
