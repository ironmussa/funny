import { afterEach, beforeEach, expect, test, vi, mock } from 'bun:test';

import type { WSCloneProgressData } from '@funny/shared';
import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { err, ok } from 'neverthrow';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { CloneRepoView } from '@/components/CloneRepoView';
import { useProjectStore } from '@/stores/project-store';

/**
 * Regression: the clone used to finish inside the HTTP request, so a large
 * repository hit the server's 30 s runner timeout and the view showed an error
 * while git kept cloning. The request now only starts the clone; the view
 * finishes on the clone's last `clone:progress` event.
 */

const mocks = (() => ({
  api: {
    githubStatus: vi.fn(),
    githubUser: vi.fn(),
    githubRepos: vi.fn(),
    cloneRepo: vi.fn(),
    addAllowedBrowseRoot: vi.fn(),
  },
  loadProjects: vi.fn(),
  setAddProjectOpen: vi.fn(),
  startNewThread: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastFailure: vi.fn(),
}))();

mock.module('@/lib/api', () => ({ api: mocks.api }));
interface UIStoreSlice {
  generalSettingsOpen: boolean;
  setAddProjectOpen: typeof mocks.setAddProjectOpen;
}
mock.module('@/stores/ui-store', () => ({
  useUIStore: Object.assign(
    (select: (s: UIStoreSlice) => unknown) =>
      select({ generalSettingsOpen: false, setAddProjectOpen: mocks.setAddProjectOpen }),
    { getState: () => ({ startNewThread: mocks.startNewThread }) },
  ),
}));
mock.module('@/lib/toast-error', () => ({ toastError: mocks.toastError }));
mock.module('@/components/ui/toast', () => ({
  toast: { error: mocks.toastFailure, success: mocks.toastSuccess },
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: () => null,
}));
mock.module('@/lib/url', () => ({ buildPath: (path: string) => path }));
mock.module('@/components/FolderPicker', () => ({ FolderPicker: () => null }));

const realLoadProjects = useProjectStore.getState().loadProjects;

const REPO = {
  id: 7,
  name: 'widget',
  full_name: 'acme/widget',
  description: null,
  private: false,
  clone_url: 'https://github.com/acme/widget.git',
  html_url: 'https://github.com/acme/widget',
  updated_at: new Date().toISOString(),
  stargazers_count: 0,
  language: null,
  default_branch: 'main',
  owner: { login: 'acme', avatar_url: '' },
};

function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

async function startClone(): Promise<string> {
  render(
    <MemoryRouter>
      <CloneRepoView />
      <Location />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByTestId(`clone-repo-item-${REPO.id}`));
  fireEvent.change(screen.getByTestId('clone-config-destination'), {
    target: { value: '/home/me/code' },
  });
  fireEvent.click(screen.getByTestId('clone-config-submit'));
  await waitFor(() => expect(mocks.api.cloneRepo).toHaveBeenCalledTimes(1));
  return mocks.api.cloneRepo.mock.calls[0][3];
}

function progress(data: WSCloneProgressData) {
  act(() => {
    window.dispatchEvent(new CustomEvent('clone:progress', { detail: data }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom has no IntersectionObserver (the repo list's infinite scroll).
  stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  mocks.api.githubStatus.mockResolvedValue(ok({ connected: true, source: 'profile' }));
  mocks.api.githubUser.mockResolvedValue(ok({ login: 'me', avatar_url: '', name: null }));
  mocks.api.githubRepos.mockResolvedValue(ok({ repos: [REPO], hasMore: false }));
  mocks.loadProjects.mockResolvedValue(undefined);
  useProjectStore.setState({ loadProjects: mocks.loadProjects });
});

afterEach(() => {
  cleanup();
  useProjectStore.setState({ loadProjects: realLoadProjects });
  unstubAllGlobals();
});

test('sends its cloneId and waits for the done event to open the project', async () => {
  mocks.api.cloneRepo.mockResolvedValue(ok({ cloneId: 'ignored' }));

  const cloneId = await startClone();

  expect(mocks.api.cloneRepo).toHaveBeenCalledWith(
    REPO.clone_url,
    '/home/me/code',
    'widget',
    cloneId,
  );
  // Started, not finished: no success yet.
  expect(mocks.toastSuccess).not.toHaveBeenCalled();
  expect(mocks.loadProjects).not.toHaveBeenCalled();

  // Another clone's events are not this view's.
  progress({ cloneId: 'other', phase: 'Clone complete', status: 'done', projectId: 'p-x' });
  expect(mocks.toastSuccess).not.toHaveBeenCalled();

  progress({ cloneId, phase: 'Clone complete', percent: 100, status: 'done', projectId: 'p-1' });

  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/projects/p-1'));
  expect(mocks.toastSuccess).toHaveBeenCalledWith('github.clone.success');
  expect(mocks.loadProjects).toHaveBeenCalled();
  expect(mocks.setAddProjectOpen).toHaveBeenCalledWith(false);
  expect(mocks.startNewThread).toHaveBeenCalledWith('p-1');
});

test('shows the error and returns to the form on the failed event', async () => {
  mocks.api.cloneRepo.mockResolvedValue(ok({ cloneId: 'ignored' }));

  const cloneId = await startClone();
  progress({ cloneId, phase: 'Clone failed', status: 'failed', error: 'early EOF' });

  await waitFor(() => expect(mocks.toastFailure).toHaveBeenCalledWith('github.clone.failed'));
  expect(await screen.findByTestId('clone-config-submit')).toBeTruthy();
  expect(mocks.loadProjects).not.toHaveBeenCalled();
});

test('returns to the form when the clone cannot start', async () => {
  mocks.api.cloneRepo.mockResolvedValue(
    err({ type: 'CONFLICT', message: 'A clone into /home/me/code/widget is already running' }),
  );

  await startClone();

  expect(await screen.findByTestId('clone-config-submit')).toBeTruthy();
  expect(mocks.toastError).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'CONFLICT' }),
    'cloneRepo',
  );
});

test('a retried clone opens the form filled from the failed activity and starts nothing', async () => {
  render(
    <MemoryRouter>
      <CloneRepoView
        initialValues={{
          cloneUrl: 'https://github.com/acme/widget.git',
          destinationPath: '/home/me/code',
          name: 'widget',
        }}
      />
    </MemoryRouter>,
  );
  const destination = (await screen.findByTestId('clone-config-destination')) as HTMLInputElement;
  expect(destination.value).toBe('/home/me/code');
  expect(screen.getByText('acme/widget')).toBeInTheDocument();
  expect(mocks.api.cloneRepo).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId('clone-config-submit'));
  await waitFor(() => expect(mocks.api.cloneRepo).toHaveBeenCalledTimes(1));
  expect(mocks.api.cloneRepo.mock.calls[0].slice(0, 3)).toEqual([
    'https://github.com/acme/widget.git',
    '/home/me/code',
    'widget',
  ]);
});

test('offers to allow a destination outside $HOME and retries cloning once allowed', async () => {
  mocks.api.cloneRepo
    .mockResolvedValueOnce(
      err({
        type: 'FORBIDDEN',
        code: 'outside-home',
        message: '/mnt/windows/GitHub is outside your home folder (/home/me)',
      }),
    )
    .mockResolvedValueOnce(ok({ cloneId: 'retried' }));
  mocks.api.addAllowedBrowseRoot.mockResolvedValue(
    ok({ roots: [], home: '/home/me', added: '/mnt/windows/GitHub' }),
  );

  render(
    <MemoryRouter>
      <CloneRepoView />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByTestId(`clone-repo-item-${REPO.id}`));
  fireEvent.change(screen.getByTestId('clone-config-destination'), {
    target: { value: '/mnt/windows/GitHub' },
  });
  fireEvent.click(screen.getByTestId('clone-config-submit'));

  const refusal = await screen.findByTestId('clone-config-refusal');
  expect(refusal.textContent).toContain('/mnt/windows/GitHub is outside your home folder');
  expect(mocks.toastError).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId('clone-config-allow-location'));

  await waitFor(() => {
    expect(mocks.api.addAllowedBrowseRoot).toHaveBeenCalledWith('/mnt/windows/GitHub');
    expect(mocks.api.cloneRepo).toHaveBeenCalledTimes(2);
  });
});

test('shows the backend error if allowing an outside-home location is refused', async () => {
  mocks.api.cloneRepo.mockResolvedValueOnce(
    err({
      type: 'FORBIDDEN',
      code: 'outside-home',
      message: '/mnt/windows is outside your home folder (/home/me)',
    }),
  );
  mocks.api.addAllowedBrowseRoot.mockResolvedValueOnce(
    err({ type: 'BAD_REQUEST', message: 'Folder is too broad to allow' }),
  );

  render(
    <MemoryRouter>
      <CloneRepoView />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByTestId(`clone-repo-item-${REPO.id}`));
  fireEvent.change(screen.getByTestId('clone-config-destination'), {
    target: { value: '/mnt/windows' },
  });
  fireEvent.click(screen.getByTestId('clone-config-submit'));

  fireEvent.click(await screen.findByTestId('clone-config-allow-location'));

  await waitFor(() => {
    expect(screen.getByTestId('clone-config-refusal').textContent).toContain(
      'Folder is too broad to allow',
    );
  });
  expect(screen.queryByTestId('clone-config-allow-location')).toBeNull();
});

/** Regression: only repositories of the user and their organizations could be cloned. */
test('a pasted URL offers a repository outside the list, and Enter picks it', async () => {
  render(
    <MemoryRouter>
      <CloneRepoView />
    </MemoryRouter>,
  );
  await screen.findByTestId(`clone-repo-item-${REPO.id}`);
  const input = screen.getByTestId('clone-repo-search-input');
  fireEvent.change(input, { target: { value: 'https://github.com/facebook/react/tree/main' } });
  expect(screen.getByTestId('clone-repo-url-item').textContent).toContain(
    'https://github.com/facebook/react.git',
  );

  expect(screen.getByTestId('clone-repo-search-count').textContent).toBe('2');

  // An Enter that confirms an input method's text picks nothing.
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(screen.queryByTestId('clone-config-project-name')).toBeNull();

  fireEvent.keyDown(input, { key: 'Enter' });
  expect((await screen.findByTestId<HTMLInputElement>('clone-config-project-name')).value).toBe(
    'react',
  );
  fireEvent.change(screen.getByTestId('clone-config-destination'), {
    target: { value: '/home/me/code' },
  });
  fireEvent.click(screen.getByTestId('clone-config-submit'));
  await waitFor(() => expect(mocks.api.cloneRepo).toHaveBeenCalledTimes(1));
  expect(mocks.api.cloneRepo.mock.calls[0][0]).toBe('https://github.com/facebook/react.git');
});

test('a repository already in the list is not offered twice', async () => {
  render(
    <MemoryRouter>
      <CloneRepoView />
    </MemoryRouter>,
  );
  await screen.findByTestId(`clone-repo-item-${REPO.id}`);
  fireEvent.change(screen.getByTestId('clone-repo-search-input'), {
    target: { value: 'acme/widget' },
  });
  expect(screen.queryByTestId('clone-repo-url-item')).toBeNull();
});

test('clones by URL without a GitHub connection, and Back returns to the URL', async () => {
  mocks.api.githubStatus.mockResolvedValue(ok({ connected: false }));
  render(
    <MemoryRouter>
      <CloneRepoView />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByTestId('clone-repo-use-url'));
  const input = screen.getByTestId('clone-url-input');
  const next = screen.getByTestId<HTMLButtonElement>('clone-url-continue');
  fireEvent.change(input, { target: { value: 'not a repo' } });
  expect(next.disabled).toBe(true);
  fireEvent.change(input, { target: { value: 'facebook/react' } });
  fireEvent.click(next);
  expect(await screen.findByText('facebook/react')).toBeTruthy();

  fireEvent.click(screen.getByTestId('clone-config-cancel'));
  expect(await screen.findByTestId('clone-url-input')).toBeTruthy();
  expect(mocks.api.githubRepos).not.toHaveBeenCalled();
});

test('says a clone git cannot reach may be missing or closed to the user', async () => {
  mocks.api.cloneRepo.mockResolvedValue(ok({ cloneId: 'ignored' }));
  const cloneId = await startClone();
  progress({
    cloneId,
    phase: 'Clone failed',
    status: 'failed',
    error: 'remote: Repository not found.',
  });
  await waitFor(() => expect(mocks.toastFailure).toHaveBeenCalledWith('github.clone.noAccess'));
});
