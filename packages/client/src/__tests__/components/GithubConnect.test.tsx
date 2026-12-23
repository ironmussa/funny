import { beforeEach, describe, expect, mock, spyOn, test, vi } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import '@/i18n/config';

const mocks = {
  status: vi.fn(),
  start: vi.fn(),
  accounts: vi.fn(),
  startManifest: vi.fn(),
  leaveTo: vi.fn(),
};
mock.module('@/lib/api/github-connection', () => ({
  githubConnectionApi: { getGithubConnection: mocks.status, startGithubConnection: mocks.start },
}));
mock.module('@/lib/api/github-app', () => ({
  githubAppApi: {
    getGithubAppAccounts: mocks.accounts,
    startGithubAppManifest: mocks.startManifest,
  },
}));
mock.module('@/components/github-connect/leave-to', () => ({
  leaveTo: mocks.leaveTo,
  currentPage: () => '/projects/p1',
}));

import { GithubConnectNotice } from '@/components/github-connect/GithubConnectNotice';
import { GithubStep } from '@/components/github-connect/GithubStep';
import { createDataLayer } from '@/data/data-layer';
import { buildGithubConnection } from '@/data/github-connection/testing';
import { replaceDataLayer } from '@/data/runtime';
import type { GithubConnectionStatus } from '@/lib/api/github-connection';

const ACCOUNTS = { accounts: [], hasToken: false, proposed: null, otherUsers: false };

beforeEach(() => {
  vi.clearAllMocks();
  // cmdk scrolls the active item into view; jsdom has no layout.
  Element.prototype.scrollIntoView ??= () => {};
  replaceDataLayer(createDataLayer({ userId: 'user-1' }));
  mocks.accounts.mockReturnValue(okAsync(ACCOUNTS));
  mocks.start.mockReturnValue(okAsync({ url: 'https://github.com/next' }));
});

/** The actions of a step, by test id (the account picker is an input of one). */
const actions = () =>
  screen
    .queryAllByTestId(/^github-connect-(start|link|create-app|open-settings)$/)
    .map((el) => el.dataset.testid);

const CASES: [Partial<GithubConnectionStatus>, string[]][] = [
  [{ step: 'create-app' }, ['github-connect-create-app']],
  [{ step: 'add-client-secret' }, ['github-connect-open-settings']],
  [{ step: 'ask-admin' }, []],
  [{ step: 'authorize', connection: null }, ['github-connect-start']],
  [{ step: 'choose-repositories' }, ['github-connect-start']],
  [{ step: 'choose-repositories', manageUrl: 'https://github.com/m' }, ['github-connect-link']],
  [{ step: 'choose-repositories', makePublicUrl: 'https://github.com/p' }, ['github-connect-link']],
  [{ step: 'waiting-approval' }, ['github-connect-start']],
  [{ step: 'ready' }, []],
];

describe('GithubStep', () => {
  test.each(CASES)('%j shows its one action', async (overrides, expected) => {
    render(<GithubStep status={buildGithubConnection(overrides)} projectId="p1" />);
    await waitFor(() => expect(actions()).toEqual(expected));
  });

  test('starting goes to the page the server names and comes back here', async () => {
    render(<GithubStep status={buildGithubConnection({ step: 'authorize' })} projectId="p1" />);
    fireEvent.click(screen.getByTestId('github-connect-start'));
    await waitFor(() => expect(mocks.leaveTo).toHaveBeenCalledWith('https://github.com/next'));
    expect(mocks.start).toHaveBeenCalledWith({ projectId: 'p1', returnTo: '/projects/p1' });
  });

  test("the App is proposed under the account of the project's repository", async () => {
    mocks.accounts.mockReturnValue(
      okAsync({ ...ACCOUNTS, proposed: { login: 'acme', type: 'org' }, otherUsers: true }),
    );
    mocks.startManifest.mockReturnValue(
      okAsync({ action: 'https://github.com/new', manifest: '{}' }),
    );
    const submit = spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    render(<GithubStep status={buildGithubConnection({ step: 'create-app' })} projectId="p1" />);
    await waitFor(() => expect(screen.getByTestId('github-app-target')).toHaveTextContent('acme'));
    fireEvent.click(screen.getByTestId('github-connect-others'));
    fireEvent.click(screen.getByTestId('github-connect-create-app'));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(mocks.accounts).toHaveBeenCalledWith('p1');
    expect(mocks.startManifest).toHaveBeenCalledWith({
      target: 'org',
      org: 'acme',
      public: false,
      projectId: 'p1',
      returnTo: '/projects/p1',
    });
    submit.mockRestore();
  });
});

describe('GithubConnectNotice', () => {
  const show = (status: GithubConnectionStatus) => {
    mocks.status.mockReturnValue(okAsync(status));
    return render(<GithubConnectNotice projectId="p1" ready={<p data-testid="ready" />} />);
  };

  test('is absent for a project that is not on GitHub', async () => {
    const { container } = show(buildGithubConnection({ step: 'authorize', repo: null }));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledWith('p1'));
    expect(container.innerHTML).toBe('');
  });

  test('looks again when the user comes back from GitHub', async () => {
    show(buildGithubConnection({ step: 'choose-repositories', manageUrl: 'https://github.com/m' }));
    await screen.findByTestId('github-connect-notice');
    mocks.status.mockReturnValue(okAsync(buildGithubConnection()));
    fireEvent.focus(window);
    expect(await screen.findByTestId('ready')).toBeInTheDocument();
    expect(screen.queryByTestId('github-connect-notice')).toBeNull();
  });
});
