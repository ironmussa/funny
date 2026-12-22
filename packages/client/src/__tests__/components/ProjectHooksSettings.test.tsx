import { beforeEach, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import { mockT } from '../helpers/mock-i18n';

const mocks = (() => ({ listHooks: vi.fn(), acceptHooks: vi.fn(), toastError: vi.fn() }))();

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
mock.module('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), error: mocks.toastError },
}));
mock.module('@/lib/api', () => ({ api: mocks }));

import { ProjectHooksSettings } from '@/components/ProjectHooksSettings';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useProjectStore } from '@/stores/project-store';

const hook = { hookType: 'pre-commit', index: 0, label: 'Lint', command: 'x', enabled: true };

beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.setState({ selectedProjectId: 'p1' });
  mocks.listHooks.mockReturnValue(okAsync([{ ...hook, review: 'v1' }]));
});

const show = () =>
  render(
    <TooltipProvider>
      <ProjectHooksSettings />
    </TooltipProvider>,
  );

test('commands funny does not run are allowed as they were shown', async () => {
  mocks.acceptHooks.mockReturnValue(okAsync({ ok: true }));
  show();
  const allow = await screen.findByTestId('hooks-review-allow');
  mocks.listHooks.mockReturnValue(okAsync([hook]));
  fireEvent.click(allow);
  await waitFor(() => expect(screen.queryByTestId('hooks-review')).toBeNull());
  expect(mocks.acceptHooks).toHaveBeenCalledWith('p1', 'v1');
  expect(screen.getByTestId('hook-item-pre-commit:0')).toBeInTheDocument();
});

test('a file that changed since is shown again', async () => {
  mocks.acceptHooks.mockReturnValue(errAsync({ type: 'CONFLICT', message: 'changed' }));
  show();
  const allow = await screen.findByTestId('hooks-review-allow');
  mocks.listHooks.mockReturnValue(okAsync([{ ...hook, label: 'Other', review: 'v2' }]));
  fireEvent.click(allow);
  expect(await screen.findByText('Other')).toBeInTheDocument();
  expect(mocks.toastError).toHaveBeenCalledWith('hooks.reviewError');
});
