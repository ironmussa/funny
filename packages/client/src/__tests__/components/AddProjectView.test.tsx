import { afterEach, beforeEach, expect, test, vi, type Mock, mock } from 'bun:test';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { err, ok } from 'neverthrow';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { AddProjectView } from '@/components/AddProjectView';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';

interface AddProjectMocks {
  createProject: Mock<(...args: any[]) => any>;
  listProjects: Mock<(...args: any[]) => any>;
  loadProjects: Mock<(...args: any[]) => any>;
  toastError: Mock<(...args: any[]) => any>;
  toast: Mock<(...args: any[]) => any>;
  orgId: string | null;
}

const mocks = ((): AddProjectMocks => ({
  createProject: vi.fn(),
  listProjects: vi.fn(),
  loadProjects: vi.fn(),
  toastError: vi.fn(),
  toast: vi.fn(),
  orgId: null,
}))();
mock.module('@/lib/api', () => ({ api: mocks }));
mock.module('@/stores/auth-store', () => ({
  useAuthStore: { getState: () => ({ activeOrgId: mocks.orgId }) },
}));
mock.module('@/lib/toast-error', () => ({ toastError: mocks.toastError }));
mock.module('@/components/ui/toast', () => ({ toast: { error: mocks.toast, success: vi.fn() } }));
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
mock.module('@/lib/url', () => ({ buildPath: (path: string) => path }));
mock.module('@/components/CloneRepoView', () => ({ CloneRepoView: () => null }));
mock.module('@/components/FolderPicker', () => ({ FolderPicker: () => null }));
mock.module('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null,
}));
function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}
function submit() {
  render(
    <MemoryRouter>
      <AddProjectView />
      <Location />
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByTestId('add-project-name'), { target: { value: 'Broncos' } });
  fireEvent.change(screen.getByTestId('add-project-path'), { target: { value: '/repos/broncos' } });
  fireEvent.click(screen.getByTestId('add-project-submit'));
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.orgId = null;
  mocks.createProject.mockResolvedValue(err({ type: 'CONFLICT', message: 'Already exists' }));
  mocks.loadProjects.mockResolvedValue(undefined);
  useProjectStore.setState({ loadProjects: mocks.loadProjects });
});
const realLoadProjects = useProjectStore.getState().loadProjects;
afterEach(() => {
  cleanup();
  useProjectStore.setState({ loadProjects: realLoadProjects });
});
test('offers to open the existing project after refreshing the list', async () => {
  mocks.listProjects.mockResolvedValue(ok([{ id: 'p1', name: 'Broncos', path: '/repos/broncos' }]));
  submit();
  await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  expect(mocks.listProjects).toHaveBeenCalledWith(null);
  expect(mocks.loadProjects).toHaveBeenCalled();
  expect(screen.getByTestId('location').textContent).toBe('/');
  act(() => mocks.toast.mock.calls[0][1].action.onClick());
  expect(screen.getByTestId('location').textContent).toBe('/projects/p1');
});
test('retains the error when no accessible existing project can be resolved', async () => {
  mocks.listProjects.mockResolvedValue(ok([]));
  submit();
  await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
  expect(mocks.toast).not.toHaveBeenCalled();
  expect(screen.getByTestId('location').textContent).toBe('/');
});
test('a created project lands on its new-thread composer, before the list has it', async () => {
  mocks.createProject.mockResolvedValue(ok({ id: 'p9', name: 'Broncos', path: '/repos/broncos' }));
  useUIStore.setState({ newThreadProjectId: null });
  submit();
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/projects/p9'));
  expect(useUIStore.getState().newThreadProjectId).toBe('p9');
});
