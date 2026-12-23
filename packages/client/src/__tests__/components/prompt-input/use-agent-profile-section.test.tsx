import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import type {
  AgentExecutionProfileResponse,
  ProjectAgentProfileBindingResponse,
} from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { useAgentProfileSection } from '@/components/prompt-input/use-agent-profile-section';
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

/** Renders the section the "+" menu would show, as plain buttons. */
function Harness({ projectId, provider }: { projectId?: string; provider: string }) {
  const section = useAgentProfileSection(projectId, provider);
  if (!section) return null;
  return (
    <div data-testid="prompt-agent-profile" aria-disabled={section.disabled ? 'true' : 'false'}>
      <span data-testid="chosen">
        {section.options.find((option) => option.value === section.value)?.label}
      </span>
      {section.options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-testid={option.testId}
          onClick={() => section.onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function chosen() {
  return screen.getByTestId('chosen').textContent ?? '';
}

async function choose(name: RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

describe('useAgentProfileSection', () => {
  beforeEach(() => replaceDataLayer(createDataLayer({ userId: null })));
  afterEach(() => mock.restore());

  test("shows the project's bound profile for its provider", () => {
    seedProfiles([workProfile, personalProfile]);
    seedBinding(workProfile);
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
    expect(chosen()).toContain('Work account');
  });

  test('lists only the selected provider’s profiles plus Runner default', async () => {
    seedProfiles([workProfile, personalProfile, codexProfile]);
    seedBinding(workProfile);
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
    const options = screen.getAllByRole('button').map((o) => o.textContent);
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
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
    await choose(/Personal account/);
    expect(update).toHaveBeenCalledWith(PROJECT_ID, { profileId: 'prof-2' });
    await waitFor(() => expect(readBinding()?.profile?.id).toBe('prof-2'));
    await waitFor(() => expect(chosen()).toContain('Personal account'));
  });

  test('choosing Runner default clears the binding', async () => {
    seedProfiles([workProfile]);
    seedBinding(workProfile);
    const update = spyOn(
      agentExecutionProfilesApi,
      'updateProjectAgentProfileBinding',
    ).mockImplementation(() => okAsync({ projectId: PROJECT_ID, profile: null }));
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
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
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
    await choose(/Personal account/);
    expect(screen.getByTestId('prompt-agent-profile')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => resolve({ projectId: PROJECT_ID, profile: personalProfile }));
    await waitFor(() =>
      expect(screen.getByTestId('prompt-agent-profile')).toHaveAttribute('aria-disabled', 'false'),
    );
  });

  test('a failed write keeps the previous binding', async () => {
    seedProfiles([workProfile, personalProfile]);
    seedBinding(workProfile);
    spyOn(agentExecutionProfilesApi, 'updateProjectAgentProfileBinding').mockImplementation(() =>
      errAsync({ type: 'INTERNAL', message: 'boom' } satisfies DomainError),
    );
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
    await choose(/Personal account/);
    expect(readBinding()?.profile?.id).toBe('prof-1');
    expect(chosen()).toContain('Work account');
  });

  test('is shown with Runner default when profiles exist but none is bound', () => {
    seedProfiles([workProfile]);
    seedBinding(null);
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
    expect(chosen()).toContain('prompt.agentProfileRunnerDefault');
  });

  test('shows Runner default when the binding targets another provider', () => {
    seedProfiles([workProfile, codexProfile]);
    seedBinding(codexProfile);
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="claude" />);
    expect(chosen()).toContain('prompt.agentProfileRunnerDefault');
  });

  test('hides when the selected provider has no profiles', () => {
    seedProfiles([workProfile]);
    seedBinding(workProfile);
    renderWithProviders(<Harness projectId={PROJECT_ID} provider="codex" />);
    expect(screen.queryByTestId('prompt-agent-profile')).toBeNull();
  });

  test('hides without a project', () => {
    seedProfiles([workProfile]);
    renderWithProviders(<Harness provider="claude" />);
    expect(screen.queryByTestId('prompt-agent-profile')).toBeNull();
  });
});
