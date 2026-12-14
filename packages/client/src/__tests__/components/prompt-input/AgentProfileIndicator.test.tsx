import { afterEach, beforeEach, describe, expect, mock, spyOn, test, vi } from 'bun:test';

import type {
  AgentExecutionProfileResponse,
  ProjectAgentProfileBindingResponse,
} from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { AgentProfileIndicator } from '@/components/prompt-input/AgentProfileIndicator';
import { createDataLayer } from '@/data/data-layer';
import { getDataLayer, replaceDataLayer } from '@/data/runtime';
import { agentExecutionProfilesApi } from '@/lib/api/agent-execution-profiles';

import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const PROJECT_ID = 'p1';

function profile(id: string, name: string, provider: string): AgentExecutionProfileResponse {
  return {
    id,
    name,
    provider,
    config: { claude: { configDir: `~/.claude-${id}` } },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  } as AgentExecutionProfileResponse;
}

const workProfile = profile('prof-1', 'Work account', 'claude');
const personalProfile = profile('prof-2', 'Personal account', 'claude');
const codexProfile = profile('prof-3', 'Codex account', 'codex');

function seedProfiles(profiles: AgentExecutionProfileResponse[]) {
  getDataLayer().queryClient.setQueryData(['agent-profiles'], profiles);
}

function seedBinding(bound: AgentExecutionProfileResponse | null) {
  getDataLayer().queryClient.setQueryData(['agent-profile-binding', PROJECT_ID], {
    projectId: PROJECT_ID,
    profile: bound,
  });
}

function readBinding() {
  return getDataLayer().queryClient.getQueryData<ProjectAgentProfileBindingResponse>([
    'agent-profile-binding',
    PROJECT_ID,
  ]);
}

function openSelector() {
  // jsdom has no scrollIntoView; the open Select calls it.
  Element.prototype.scrollIntoView = vi.fn();
  fireEvent.click(screen.getByTestId('prompt-agent-profile'));
}

async function choose(name: RegExp) {
  const option = await screen.findByRole('option', { name });
  await act(async () => {
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.click(option);
  });
}

describe('AgentProfileIndicator', () => {
  beforeEach(() => replaceDataLayer(createDataLayer({ userId: null })));
  afterEach(() => mock.restore());

  test("shows the project's bound profile for its provider", () => {
    seedProfiles([workProfile, personalProfile]);
    seedBinding(workProfile);
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    expect(screen.getByTestId('prompt-agent-profile').textContent).toContain('Work account');
  });

  test('keeps the icon beside the name, not wrapped in a span the trigger clamps', () => {
    seedProfiles([workProfile]);
    seedBinding(workProfile);
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    const trigger = screen.getByTestId('prompt-agent-profile');
    // The trigger's `[&>span]:line-clamp-1` turns a wrapping span into a block
    // box, which stacked the icon above the name.
    const icon = trigger.querySelector('svg');
    expect(icon?.parentElement).toBe(trigger);
  });

  test('lists only the selected provider’s profiles plus Runner default', async () => {
    seedProfiles([workProfile, personalProfile, codexProfile]);
    seedBinding(workProfile);
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    openSelector();
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options).toEqual([
      'prompt.agentProfileRunnerDefault',
      'Work account',
      'Personal account',
    ]);
  });

  test('choosing a profile updates the project binding and shows it', async () => {
    seedProfiles([workProfile, personalProfile]);
    seedBinding(workProfile);
    const update = spyOn(
      agentExecutionProfilesApi,
      'updateProjectAgentProfileBinding',
    ).mockImplementation(() => okAsync({ projectId: PROJECT_ID, profile: personalProfile }));
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    openSelector();
    await choose(/Personal account/);
    expect(update).toHaveBeenCalledWith(PROJECT_ID, { profileId: 'prof-2' });
    await waitFor(() => expect(readBinding()?.profile?.id).toBe('prof-2'));
    await waitFor(() =>
      expect(screen.getByTestId('prompt-agent-profile').textContent).toContain('Personal account'),
    );
  });

  test('choosing Runner default clears the binding', async () => {
    seedProfiles([workProfile]);
    seedBinding(workProfile);
    const update = spyOn(
      agentExecutionProfilesApi,
      'updateProjectAgentProfileBinding',
    ).mockImplementation(() => okAsync({ projectId: PROJECT_ID, profile: null }));
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    openSelector();
    await choose(/prompt\.agentProfileRunnerDefault/);
    expect(update).toHaveBeenCalledWith(PROJECT_ID, { profileId: null });
    await waitFor(() => expect(readBinding()?.profile).toBeNull());
  });

  test('is disabled while the write is pending', async () => {
    seedProfiles([workProfile, personalProfile]);
    seedBinding(workProfile);
    let resolve: (value: ProjectAgentProfileBindingResponse) => void = () => {};
    const pending = new Promise<ProjectAgentProfileBindingResponse>((r) => {
      resolve = r;
    });
    spyOn(agentExecutionProfilesApi, 'updateProjectAgentProfileBinding').mockImplementation(() =>
      ResultAsync.fromSafePromise(pending),
    );
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    openSelector();
    await choose(/Personal account/);
    expect(screen.getByTestId('prompt-agent-profile')).toBeDisabled();
    await act(async () => resolve({ projectId: PROJECT_ID, profile: personalProfile }));
    await waitFor(() => expect(screen.getByTestId('prompt-agent-profile')).not.toBeDisabled());
  });

  test('a failed write keeps the previous binding', async () => {
    seedProfiles([workProfile, personalProfile]);
    seedBinding(workProfile);
    spyOn(agentExecutionProfilesApi, 'updateProjectAgentProfileBinding').mockImplementation(() =>
      errAsync({ type: 'INTERNAL', message: 'boom' } satisfies DomainError),
    );
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    openSelector();
    await choose(/Personal account/);
    expect(readBinding()?.profile?.id).toBe('prof-1');
    expect(screen.getByTestId('prompt-agent-profile').textContent).toContain('Work account');
  });

  test('is shown with Runner default when profiles exist but none is bound', () => {
    seedProfiles([workProfile]);
    seedBinding(null);
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    expect(screen.getByTestId('prompt-agent-profile').textContent).toContain(
      'prompt.agentProfileRunnerDefault',
    );
  });

  test('shows Runner default when the binding targets another provider', () => {
    seedProfiles([workProfile, codexProfile]);
    seedBinding(codexProfile);
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="claude" />);
    expect(screen.getByTestId('prompt-agent-profile').textContent).toContain(
      'prompt.agentProfileRunnerDefault',
    );
  });

  test('hides when the selected provider has no profiles', () => {
    seedProfiles([workProfile]);
    seedBinding(workProfile);
    renderWithProviders(<AgentProfileIndicator projectId={PROJECT_ID} provider="codex" />);
    expect(screen.queryByTestId('prompt-agent-profile')).toBeNull();
  });

  test('hides without a project', () => {
    seedProfiles([workProfile]);
    renderWithProviders(<AgentProfileIndicator provider="claude" />);
    expect(screen.queryByTestId('prompt-agent-profile')).toBeNull();
  });
});
