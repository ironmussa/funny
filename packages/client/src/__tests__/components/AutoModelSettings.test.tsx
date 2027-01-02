import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import type { UserProfile } from '@funny/shared';
import {
  DEFAULT_AUTO_MODEL_LEVELS,
  resolveAutoModelLevels,
  type AutoModelLevels,
} from '@funny/shared/contracts/auto-model';
import { getDefaultModel } from '@funny/shared/models';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync, ResultAsync } from 'neverthrow';

import { mockT } from '../helpers/mock-i18n';

const state: { available: boolean; levels: AutoModelLevels } = {
  available: true,
  levels: DEFAULT_AUTO_MODEL_LEVELS,
};
const updateProfile = vi.fn();
mock.module('@/data/profile/actions', () => ({ updateProfile }));
mock.module('@/data/profile/hooks', () => ({
  useProfile: () => ({ autoModelLevels: state.levels }) as Partial<UserProfile>,
}));
mock.module('@/data/model-router/hooks', () => ({
  useAutoModelAvailable: () => state.available,
}));
mock.module('@/data/runner/hooks', () => ({ useAcpModels: () => ({}) }));
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { AutoModelSettings } = await import('@/components/settings/AutoModelSettings');

// The combobox's list scrolls to its picked option, which happy-dom cannot do.
Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
  updateProfile.mockReset();
  updateProfile.mockReturnValue(okAsync({}));
  state.available = true;
  state.levels = DEFAULT_AUTO_MODEL_LEVELS;
});
afterEach(() => vi.clearAllMocks());

test('nothing is shown where the server cannot choose', () => {
  state.available = false;
  const { container } = render(<AutoModelSettings />);
  expect(container.innerHTML).toBe('');
});

test('a level moves to another provider with that provider’s default model', async () => {
  render(<AutoModelSettings />);
  const provider = screen.getByTestId('settings-auto-model-mid-provider');
  expect(provider).toHaveTextContent('Claude');
  fireEvent.click(provider);
  fireEvent.click(await screen.findByRole('option', { name: /^Codex/ }));
  await waitFor(() =>
    expect(updateProfile).toHaveBeenCalledWith({
      autoModelLevels: { mid: { provider: 'codex', model: getDefaultModel('codex') } },
    }),
  );
});

test('a saved model the provider no longer lists is still shown', () => {
  state.levels = resolveAutoModelLevels({ light: { provider: 'pi', model: 'zai/glm-9' } });
  render(<AutoModelSettings />);
  expect(screen.getByTestId('settings-auto-model-light-model')).toHaveTextContent('zai/glm-9');
});

test('the defaults are one click away', async () => {
  render(<AutoModelSettings />);
  fireEvent.click(screen.getByTestId('settings-auto-model-reset'));
  await waitFor(() =>
    expect(updateProfile).toHaveBeenCalledWith({
      autoModelLevels: { light: null, mid: null, frontier: null },
    }),
  );
});

test('a change waits for the one before it, so an older answer never comes last', async () => {
  let answer = (): void => {};
  updateProfile.mockReturnValueOnce(
    ResultAsync.fromSafePromise(new Promise<void>((resolve) => (answer = resolve))),
  );
  render(<AutoModelSettings />);
  const reset = screen.getByTestId('settings-auto-model-reset');
  fireEvent.click(reset);
  fireEvent.click(reset);
  await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(1));
  answer();
  await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2));
});
