import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { UserProfile } from '@funny/shared';
import { agentThreadModelKey } from '@funny/shared/contracts/agent-thread-models';
import { DEFAULT_AUTO_MODEL_LEVELS } from '@funny/shared/contracts/auto-model';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { mockT } from '../helpers/mock-i18n';

// cmdk scrolls the selected option into view; happy-dom has no such method.
Element.prototype.scrollIntoView ??= () => {};

const updateProfile = vi.fn();
mock.module('@/lib/api/profile', () => ({
  profileApi: { getProfile: vi.fn(), updateProfile, completeSetup: vi.fn() },
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
mock.module('@/data/runner/hooks', () => ({ useAcpModels: () => ({}) }));

import { AgentThreadModelsSetting } from '@/components/settings/AgentThreadModelsSetting';
import { UtilityModelSettings } from '@/components/settings/UtilityModelSettings';
import { profileQuery, writeProfile } from '@/data/profile/queries';
import { getDataLayer } from '@/data/runtime';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

function profile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'p1',
    userId: 'user-1',
    gitName: null,
    gitEmail: null,
    providerKeys: {},
    hasGithubToken: false,
    hasAssemblyaiKey: false,
    setupCompleted: true,
    defaultEditor: null,
    useInternalEditor: null,
    terminalShell: null,
    toolPermissions: null,
    theme: null,
    utilityModel: null,
    threadRecapEnabled: true,
    threadRecapMinAbsenceMinutes: 5,
    desktopToolsEnabled: false,
    desktopFramesEnabled: true,
    desktopCursorEnabled: true,
    desktopHeadedEnabled: false,
    deviceMaxEmulators: 1,
    autoModelLevels: DEFAULT_AUTO_MODEL_LEVELS,
    threadMessageLimits: { chainDepth: 10, perHour: 20, held: 5, length: 20_000 },
    agentThreadModels: null,
    createdAt: '2026-11-09T00:00:00.000Z',
    updatedAt: '2026-11-09T00:00:00.000Z',
    ...overrides,
  };
}

const cached = () => getDataLayer().queryClient.getQueryData<UserProfile>(profileQuery().queryKey);

beforeEach(() => {
  updateProfile.mockReset();
  installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

describe('UtilityModelSettings', () => {
  test('the recap switch is on by default and toggling it saves threadRecapEnabled', async () => {
    writeProfile(profile());
    updateProfile.mockReturnValue(okAsync(profile({ threadRecapEnabled: false })));
    render(<UtilityModelSettings />);

    const toggle = screen.getByTestId('settings-thread-recap-toggle');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);

    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ threadRecapEnabled: false }));
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(cached()?.threadRecapEnabled).toBe(false);
  });

  test('the recap absence shows the saved minutes and is disabled with recaps off', () => {
    writeProfile(profile({ threadRecapMinAbsenceMinutes: 30 }));
    const { unmount } = render(<UtilityModelSettings />);
    const absence = screen.getByTestId('settings-thread-recap-absence');
    expect(absence).toHaveTextContent('30');
    expect(absence).not.toHaveAttribute('data-disabled');
    unmount();

    writeProfile(profile({ threadRecapEnabled: false, threadRecapMinAbsenceMinutes: 30 }));
    render(<UtilityModelSettings />);
    expect(screen.getByTestId('settings-thread-recap-absence')).toHaveAttribute('data-disabled');
  });

  test('default renders Claude Haiku comboboxes and saving effort persists utilityModel', async () => {
    writeProfile(profile());
    const saved = { provider: 'claude' as const, model: 'haiku', effort: 'low' as const };
    updateProfile.mockReturnValue(okAsync(profile({ utilityModel: saved })));
    render(<UtilityModelSettings />);

    expect(screen.getByTestId('settings-utility-model-provider')).toHaveTextContent('Claude');
    expect(screen.getByTestId('settings-utility-model-select')).toBeTruthy();
    expect(screen.queryByTestId('settings-utility-model-name')).toBeNull();
    expect(screen.queryByTestId('settings-utility-model-base-url')).toBeNull();

    fireEvent.click(screen.getByTestId('settings-utility-model-effort-low'));
    fireEvent.click(screen.getByTestId('settings-utility-model-save'));

    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ utilityModel: saved }));
    await waitFor(() => expect(cached()?.utilityModel).toEqual(saved));
  });

  test('a legacy claude-sdk setting displays as Claude and saves as claude', async () => {
    writeProfile(profile({ utilityModel: { provider: 'claude-sdk', model: 'sonnet' } }));
    const saved = { provider: 'claude' as const, model: 'sonnet', effort: 'high' as const };
    updateProfile.mockReturnValue(okAsync(profile({ utilityModel: saved })));
    render(<UtilityModelSettings />);

    expect(screen.getByTestId('settings-utility-model-provider')).toHaveTextContent('Claude');
    fireEvent.click(screen.getByTestId('settings-utility-model-save'));

    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ utilityModel: saved }));
  });

  test('an openai-compatible model needs its base URL before it can be saved', async () => {
    writeProfile(
      profile({
        utilityModel: {
          provider: 'openai-compatible',
          model: 'llama',
          baseURL: 'http://localhost:1234/v1',
        },
      }),
    );
    updateProfile.mockReturnValue(okAsync(profile()));
    render(<UtilityModelSettings />);

    expect(screen.getByTestId('settings-utility-model-name')).toHaveValue('llama');
    expect(screen.queryByTestId('settings-utility-model-select')).toBeNull();
    const baseUrl = screen.getByTestId('settings-utility-model-base-url');
    expect(baseUrl).toHaveValue('http://localhost:1234/v1');
    fireEvent.change(baseUrl, { target: { value: '' } });
    expect(screen.getByTestId('settings-utility-model-save')).toBeDisabled();

    fireEvent.click(screen.getByTestId('settings-utility-model-reset'));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledWith({ utilityModel: null }));
  });
});

describe('AgentThreadModelsSetting', () => {
  const PREFIX = 'settings-agent-thread-model-';
  const row = (key: string) => screen.queryByTestId(`${PREFIX}${key}`);
  const saved = () => updateProfile.mock.lastCall?.[0].agentThreadModels;
  const pick = async (testId: string, option: string) => {
    fireEvent.click(screen.getByTestId(testId));
    fireEvent.click(await screen.findByRole('option', { name: option }));
  };

  beforeEach(() => {
    writeProfile(profile());
    updateProfile.mockImplementation((data) => okAsync(profile(data)));
  });

  test('starts from the default list; adding, a note and removing save the whole list', async () => {
    render(<AgentThreadModelsSetting />);
    for (const model of ['opus-5.6', 'sonnet-5.6', 'haiku-5.5']) {
      expect(row(`claude:${model}`)).toBeInTheDocument();
    }

    const note = screen.getByTestId(`${PREFIX}claude:haiku-5.5-note`);
    fireEvent.change(note, { target: { value: ' simple tasks ' } });
    fireEvent.blur(note);
    // Before the first save answers: neither change may be lost.
    fireEvent.click(screen.getByTestId('settings-agent-thread-models-add'));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2));
    expect(saved()).toHaveLength(4);
    expect(saved()[2]).toMatchObject({ model: 'haiku-5.5', note: 'simple tasks' });

    fireEvent.click(screen.getByTestId(`${PREFIX}claude:opus-5.6-remove`));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(3));
    expect(saved()).toHaveLength(3);
    expect(row('claude:opus-5.6')).toBeNull();
  });

  test('another provider brings a model of its own and keeps the note; a repeated model is not saved', async () => {
    writeProfile(
      profile({
        agentThreadModels: [
          { provider: 'claude', model: 'opus-5.6', effort: 'max', note: 'hard ones' },
          { provider: 'claude', model: 'sonnet-5.6', note: '' },
        ],
      }),
    );
    render(<AgentThreadModelsSetting />);
    expect(screen.getByTestId(`${PREFIX}claude:opus-5.6:max-effort`)).toHaveTextContent('Max');

    await pick(`${PREFIX}claude:opus-5.6:max-provider`, 'Codex');
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(1));
    expect(saved()[0]).toMatchObject({ provider: 'codex', note: 'hard ones' });
    expect(saved()[0].effort).toBeUndefined();

    fireEvent.click(screen.getByTestId('settings-agent-thread-models-add'));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2));
    await pick(`${PREFIX}${agentThreadModelKey(saved()[2])}-model`, 'Sonnet 5.6');
    expect(updateProfile).toHaveBeenCalledTimes(2);
  });
});
