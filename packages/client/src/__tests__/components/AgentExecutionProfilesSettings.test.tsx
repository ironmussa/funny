import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { AgentExecutionProfileResponse } from '@funny/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { mockT } from '../helpers/mock-i18n';

const mockListAgentExecutionProfiles = (() => vi.fn())();
const mockCreateAgentExecutionProfile = (() => vi.fn())();
const mockUpdateAgentExecutionProfile = (() => vi.fn())();
const mockDeleteAgentExecutionProfile = (() => vi.fn())();
const mockGetProjectAgentProfileBinding = (() => vi.fn())();
const mockUpdateProjectAgentProfileBinding = (() => vi.fn())();

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

mock.module('@/lib/api', () => ({
  api: {
    listAgentExecutionProfiles: mockListAgentExecutionProfiles,
    createAgentExecutionProfile: mockCreateAgentExecutionProfile,
    updateAgentExecutionProfile: mockUpdateAgentExecutionProfile,
    deleteAgentExecutionProfile: mockDeleteAgentExecutionProfile,
    getProjectAgentProfileBinding: mockGetProjectAgentProfileBinding,
    updateProjectAgentProfileBinding: mockUpdateProjectAgentProfileBinding,
  },
}));

import {
  AgentExecutionProfilesSettings,
  ProjectAgentExecutionProfileSettings,
} from '@/components/settings/AgentExecutionProfilesSettings';
import { buildProject, withProjects } from '@/data/projects/testing';
import { useProjectStore } from '@/stores/project-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTerminalStore } from '@/stores/terminal-store';

function renderInRouter(ui: ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

const workProfile: AgentExecutionProfileResponse = {
  id: 'profile-1',
  name: 'Work Claude',
  provider: 'claude',
  config: { claude: { configDir: '/home/user/.claude-work' } },
  createdAt: '2026-06-23T00:00:00.000Z',
  updatedAt: '2026-06-23T00:00:00.000Z',
};

function resetMocks() {
  mockListAgentExecutionProfiles.mockReset();
  mockCreateAgentExecutionProfile.mockReset();
  mockUpdateAgentExecutionProfile.mockReset();
  mockDeleteAgentExecutionProfile.mockReset();
  mockGetProjectAgentProfileBinding.mockReset();
  mockUpdateProjectAgentProfileBinding.mockReset();
}

describe('AgentExecutionProfilesSettings', () => {
  beforeEach(() => {
    resetMocks();
    useProjectStore.setState(
      withProjects({
        projects: [buildProject({ id: 'project-1', name: 'Project One' })],
        selectedProjectId: 'project-1',
      }),
    );
    // A Linux runner: the login command shows the POSIX form first.
    useSettingsStore.setState({
      availableShells: [{ id: 'bash', label: 'Bash', path: '/bin/bash' }],
      shellsLoaded: true,
    });
  });

  test('loads profiles and the selected project binding', async () => {
    mockListAgentExecutionProfiles.mockReturnValue(okAsync({ profiles: [workProfile] }));
    mockGetProjectAgentProfileBinding.mockReturnValue(
      okAsync({ projectId: 'project-1', profile: workProfile }),
    );

    renderInRouter(<ProjectAgentExecutionProfileSettings />);

    await waitFor(() => {
      expect(screen.getByTestId('agent-profile-project-select')).toBeInTheDocument();
    });
    expect(mockGetProjectAgentProfileBinding).toHaveBeenCalledWith('project-1');
    expect(screen.queryByTestId('agent-profile-create-name')).not.toBeInTheDocument();
  });

  test('creates a Claude profile', async () => {
    useProjectStore.setState(withProjects({ projects: [], selectedProjectId: null }));
    mockListAgentExecutionProfiles.mockReturnValue(okAsync({ profiles: [] }));
    mockCreateAgentExecutionProfile.mockReturnValue(okAsync(workProfile));

    renderInRouter(<AgentExecutionProfilesSettings />);

    await waitFor(() => {
      expect(screen.getByTestId('agent-profile-create-name')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('agent-profile-create-name'), {
      target: { value: 'Work Claude' },
    });
    fireEvent.change(screen.getByTestId('agent-profile-create-config-dir'), {
      target: { value: '/home/user/.claude-work' },
    });
    expect(
      screen.getByText('CLAUDE_CONFIG_DIR=/home/user/.claude-work claude auth login'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('agent-profile-create'));

    await waitFor(() => {
      expect(mockCreateAgentExecutionProfile).toHaveBeenCalledWith({
        provider: 'claude',
        name: 'Work Claude',
        config: { claude: { configDir: '/home/user/.claude-work' } },
      });
    });
    expect(await screen.findByTestId('agent-profile-profile-1')).toBeInTheDocument();
    expect(mockGetProjectAgentProfileBinding).not.toHaveBeenCalled();
  });

  test('quotes Claude auth command directories with spaces', async () => {
    useProjectStore.setState(withProjects({ projects: [], selectedProjectId: null }));
    mockListAgentExecutionProfiles.mockReturnValue(okAsync({ profiles: [] }));

    renderInRouter(<AgentExecutionProfilesSettings />);

    await waitFor(() => {
      expect(screen.getByTestId('agent-profile-create-config-dir')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('agent-profile-create-config-dir'), {
      target: { value: '/home/user/Claude Work' },
    });

    expect(
      screen.getByText("CLAUDE_CONFIG_DIR='/home/user/Claude Work' claude auth login"),
    ).toBeInTheDocument();
  });

  test('fills the config directory from the name until it is edited', async () => {
    mockListAgentExecutionProfiles.mockReturnValue(okAsync({ profiles: [] }));
    renderInRouter(<AgentExecutionProfilesSettings />);
    const name = await screen.findByTestId('agent-profile-create-name');
    const configDir = screen.getByTestId('agent-profile-create-config-dir');

    fireEvent.change(name, { target: { value: 'goliiive' } });
    expect(configDir).toHaveValue('~/.claude-goliiive');

    fireEvent.change(configDir, { target: { value: '~/custom' } });
    fireEvent.change(name, { target: { value: 'goliiive two' } });
    expect(configDir).toHaveValue('~/custom');
  });

  test('shows the login command for Windows shells', async () => {
    mockListAgentExecutionProfiles.mockReturnValue(okAsync({ profiles: [] }));
    renderInRouter(<AgentExecutionProfilesSettings />);
    fireEvent.change(await screen.findByTestId('agent-profile-create-name'), {
      target: { value: 'work' },
    });

    fireEvent.click(screen.getByTestId('agent-profile-login-shell-powershell'));
    expect(screen.getByTestId('agent-profile-auth-command')).toHaveTextContent(
      '$env:CLAUDE_CONFIG_DIR = "$HOME\\.claude-work"; claude auth login',
    );
    fireEvent.click(screen.getByTestId('agent-profile-login-shell-cmd'));
    expect(screen.getByTestId('agent-profile-auth-command')).toHaveTextContent(
      'set "CLAUDE_CONFIG_DIR=%USERPROFILE%\\.claude-work" && claude auth login',
    );
  });

  test('runs a saved profile login in a funny terminal of the project', async () => {
    useTerminalStore.setState({ tabs: [], panelVisibleByProject: {} });
    mockListAgentExecutionProfiles.mockReturnValue(okAsync({ profiles: [workProfile] }));
    renderInRouter(<AgentExecutionProfilesSettings />);

    fireEvent.click(await screen.findByTestId('agent-profile-run-auth-command'));

    const tab = useTerminalStore.getState().tabs.at(-1);
    expect(tab?.projectId).toBe('project-1');
    expect(tab?.initialCommand).toBe('CLAUDE_CONFIG_DIR=/home/user/.claude-work claude auth login');
    expect(useTerminalStore.getState().panelVisibleByProject['project-1']).toBe(true);
  });
});
