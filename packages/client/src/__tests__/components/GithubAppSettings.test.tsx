import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import '@/i18n/config';

const mocks = (() => ({
  getGithubAppStatus: vi.fn(),
  connectExistingGithubApp: vi.fn(),
  disconnectGithubApp: vi.fn(),
  getGithubConnection: vi.fn(),
  disconnectGithub: vi.fn(),
}))();

mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
mock.module('@/lib/api', () => ({ api: mocks }));
mock.module('@/lib/api/github-connection', () => ({ githubConnectionApi: mocks }));

import { GithubAppSettings } from '@/components/settings/GithubAppSettings';
import { createDataLayer } from '@/data/data-layer';
import { buildGithubConnection, seedGithubConnection } from '@/data/github-connection/testing';
import { replaceDataLayer } from '@/data/runtime';
import { useAuthStore } from '@/stores/auth-store';

function signIn(role: 'admin' | 'user') {
  // SAFETY: the page reads only the user's role.
  useAuthStore.setState({ user: { id: 'u1', role } as never });
}

describe('GithubAppSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signIn('admin');
    seedGithubConnection(undefined, buildGithubConnection());
    mocks.getGithubConnection.mockReturnValue(okAsync(buildGithubConnection()));
  });

  test('the account comes first, and a user who is not an admin sees no App', async () => {
    signIn('user');
    seedGithubConnection(undefined, buildGithubConnection({ step: 'authorize', connection: null }));
    render(<GithubAppSettings tokenSection={<p data-testid="token" />} />);
    expect(screen.getByTestId('github-connect-start')).toBeInTheDocument();
    expect(screen.getByTestId('token')).toBeInTheDocument();
    expect(screen.queryByTestId('github-app-existing-open')).toBeNull();
    expect(mocks.getGithubAppStatus).not.toHaveBeenCalled();
  });

  test('a connected account is shown and can be disconnected', async () => {
    signIn('user');
    mocks.disconnectGithub.mockReturnValue(okAsync({ ok: true }));
    mocks.getGithubConnection.mockReturnValue(
      okAsync(buildGithubConnection({ step: 'authorize', connection: null })),
    );
    render(<GithubAppSettings />);
    expect(screen.getByTestId('github-step-ready')).toHaveTextContent('octo');
    // The card names what is connected, beside the personal access token's card.
    expect(
      within(screen.getByTestId('github-account-section')).getByText('GitHub App'),
    ).toBeVisible();
    expect(screen.getByTestId('github-connection-status')).toHaveTextContent('Connected');
    fireEvent.click(screen.getByTestId('github-connection-disconnect'));
    expect(await screen.findByTestId('github-connect-start')).toBeInTheDocument();
    expect(screen.getByTestId('github-connection-status')).toHaveTextContent('Not connected');
    expect(screen.queryByTestId('github-connection-disconnect')).toBeNull();
  });

  test('a connection that cannot be read says why when the reason is known', async () => {
    signIn('user');
    replaceDataLayer(createDataLayer({ userId: 'u1', orgId: null }));
    mocks.getGithubConnection.mockReturnValue(
      errAsync({ type: 'NOT_FOUND', message: 'x', friendlyMessage: 'The server is older' }),
    );
    render(<GithubAppSettings />);
    expect(await screen.findByTestId('github-connection-error')).toHaveTextContent(
      'The server is older',
    );
  });

  test('a connection that cannot be read for another reason keeps the plain text', async () => {
    signIn('user');
    replaceDataLayer(createDataLayer({ userId: 'u1', orgId: null }));
    mocks.getGithubConnection.mockReturnValue(errAsync({ type: 'INTERNAL', message: 'x' }));
    render(<GithubAppSettings />);
    expect(await screen.findByTestId('github-connection-error')).toHaveTextContent(
      'Your GitHub connection could not be read.',
    );
  });

  test('the account and the App of the server are separate sections', async () => {
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({ configured: true, source: 'database', appId: '77', slug: 'funny-acme' }),
    );
    render(<GithubAppSettings tokenSection={<p data-testid="token" />} />);
    const app = within(await screen.findByTestId('github-app-section'));
    const account = within(screen.getByTestId('github-account-section'));
    expect(app.getByTestId('github-app-connected')).toBeInTheDocument();
    expect(app.queryByTestId('token')).toBeNull();
    expect(account.getByTestId('github-step-ready')).toBeInTheDocument();
    expect(account.getByTestId('token')).toBeInTheDocument();
    expect(account.queryByTestId('github-app-connected')).toBeNull();
  });

  test('a missing client secret is the only thing asked for, in the account card', async () => {
    const step = buildGithubConnection({ step: 'add-client-secret', connection: null });
    seedGithubConnection(undefined, step);
    mocks.getGithubConnection.mockReturnValue(
      okAsync(buildGithubConnection({ step: 'authorize', connection: null })),
    );
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({
        configured: true,
        source: 'database',
        appId: '77',
        userConnections: false,
        settingsUrl: 'https://github.com/organizations/acme/settings/apps/funny-acme',
      }),
    );
    mocks.connectExistingGithubApp.mockReturnValue(
      okAsync({ configured: true, source: 'database' }),
    );
    render(<GithubAppSettings />);
    const form = await screen.findByTestId('github-client-secret-form');
    expect(screen.getByTestId('github-account-section')).toContainElement(form);
    expect(form).toHaveTextContent(`${window.location.origin}/github/callback`);
    expect(screen.getByTestId('github-client-secret-settings')).toHaveAttribute(
      'href',
      'https://github.com/organizations/acme/settings/apps/funny-acme',
    );
    // The full form, with the private key, stays closed.
    expect(screen.queryByTestId('github-app-existing-form')).toBeNull();
    expect(screen.getByTestId('github-app-existing-open')).toHaveTextContent('Use another App');

    expect(screen.getByTestId('github-client-secret-save')).toBeDisabled();
    fireEvent.change(screen.getByTestId('github-client-secret-input'), {
      target: { value: ' s3cret ' },
    });
    fireEvent.click(screen.getByTestId('github-client-secret-save'));
    expect(await screen.findByTestId('github-connect-start')).toBeInTheDocument();
    expect(mocks.connectExistingGithubApp).toHaveBeenCalledWith({
      appId: '77',
      clientSecret: 's3cret',
    });
  });

  test('an App set by server variables takes no client secret here', async () => {
    seedGithubConnection(
      undefined,
      buildGithubConnection({ step: 'add-client-secret', connection: null }),
    );
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({ configured: true, source: 'environment', appId: '77', userConnections: false }),
    );
    render(<GithubAppSettings />);
    expect(await screen.findByTestId('github-app-connected')).toHaveTextContent(
      'GITHUB_APP_CLIENT_SECRET',
    );
    expect(screen.queryByTestId('github-client-secret-form')).toBeNull();
    expect(screen.queryByTestId('github-connect-open-settings')).toBeNull();
  });

  test('an App created from another address says which callback URL it lacks', async () => {
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({ configured: true, source: 'database', createdOrigin: 'https://old.example' }),
    );
    render(<GithubAppSettings />);
    expect(await screen.findByTestId('github-app-origin-mismatch')).toHaveTextContent(
      `${window.location.origin}/github/callback`,
    );
  });

  test('an existing App is connected with its ID and key, then the screen shows it', async () => {
    mocks.getGithubAppStatus.mockReturnValueOnce(okAsync({ configured: false, source: 'none' }));
    mocks.connectExistingGithubApp.mockReturnValue(
      okAsync({ configured: true, source: 'database', appId: '77', slug: 'funny-localhost-1' }),
    );
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({ configured: true, source: 'database', appId: '77', slug: 'funny-localhost-1' }),
    );
    render(<GithubAppSettings />);

    fireEvent.click(await screen.findByTestId('github-app-existing-open'));
    const connect = screen.getByTestId('github-app-existing-connect');
    expect(connect).toBeDisabled();
    fireEvent.change(screen.getByTestId('github-app-existing-app-id'), {
      target: { value: ' 77 ' },
    });
    fireEvent.change(screen.getByTestId('github-app-existing-private-key'), {
      target: { value: '-----BEGIN RSA PRIVATE KEY-----x-----END RSA PRIVATE KEY-----' },
    });
    expect(connect).toBeEnabled();
    fireEvent.click(connect);

    await waitFor(() =>
      expect(mocks.connectExistingGithubApp).toHaveBeenCalledWith({
        appId: '77',
        privateKey: '-----BEGIN RSA PRIVATE KEY-----x-----END RSA PRIVATE KEY-----',
      }),
    );
    expect(await screen.findByTestId('github-app-connected')).toHaveTextContent(
      'funny-localhost-1',
    );
  });

  test('an existing App the server refuses keeps the form open', async () => {
    mocks.getGithubAppStatus.mockReturnValue(okAsync({ configured: false, source: 'none' }));
    mocks.connectExistingGithubApp.mockReturnValue(
      errAsync({ type: 'BAD_REQUEST', message: 'The private key belongs to another App' }),
    );
    render(<GithubAppSettings />);

    fireEvent.click(await screen.findByTestId('github-app-existing-open'));
    fireEvent.change(screen.getByTestId('github-app-existing-app-id'), { target: { value: '78' } });
    fireEvent.change(screen.getByTestId('github-app-existing-private-key'), {
      target: { value: 'key' },
    });
    fireEvent.click(screen.getByTestId('github-app-existing-connect'));

    await waitFor(() => expect(mocks.connectExistingGithubApp).toHaveBeenCalled());
    expect(screen.getByTestId('github-app-existing-form')).toBeInTheDocument();
    expect(screen.queryByTestId('github-app-connected')).toBeNull();
  });

  test('connected from the database: install link and Disconnect', async () => {
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({
        configured: true,
        source: 'database',
        appId: '42',
        slug: 'funny-acme',
        owner: 'acme',
        installUrl: 'https://github.com/apps/funny-acme/installations/new',
      }),
    );
    mocks.disconnectGithubApp.mockReturnValue(okAsync({ ok: true }));
    render(<GithubAppSettings />);

    expect(await screen.findByTestId('github-app-install')).toHaveAttribute(
      'href',
      'https://github.com/apps/funny-acme/installations/new',
    );
    fireEvent.click(screen.getByTestId('github-app-disconnect'));
    await waitFor(() => expect(mocks.disconnectGithubApp).toHaveBeenCalled());
  });

  test('an App without checks: write says what the factory needs and links its settings', async () => {
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({
        configured: true,
        source: 'database',
        appId: '42',
        slug: 'funny-acme',
        settingsUrl: 'https://github.com/settings/apps/funny-acme',
        missingPermissions: ['checks: write'],
      }),
    );
    render(<GithubAppSettings />);

    const notice = await screen.findByTestId('github-app-missing-permissions');
    expect(notice).toHaveTextContent('The App lacks checks: write');
    expect(notice).toHaveTextContent('regression proof check');
    expect(screen.getByTestId('github-app-missing-permissions-settings')).toHaveAttribute(
      'href',
      'https://github.com/settings/apps/funny-acme',
    );
  });

  test('an installation that has not accepted the permissions is named', async () => {
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({
        configured: true,
        source: 'database',
        appId: '42',
        slug: 'funny-acme',
        missingPermissions: [],
        pendingInstallations: ['acme', 'alice'],
      }),
    );
    render(<GithubAppSettings />);

    const notice = await screen.findByTestId('github-app-pending-installations');
    expect(notice).toHaveTextContent('acme, alice');
    expect(notice).toHaveTextContent('regression proof check');
    expect(screen.queryByTestId('github-app-missing-permissions')).toBeNull();
  });

  test('an App with every permission shows no notice', async () => {
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({
        configured: true,
        source: 'database',
        appId: '42',
        slug: 'funny-acme',
        missingPermissions: [],
        pendingInstallations: [],
      }),
    );
    render(<GithubAppSettings />);
    await screen.findByTestId('github-app-connected');
    expect(screen.queryByTestId('github-app-missing-permissions')).toBeNull();
    expect(screen.queryByTestId('github-app-pending-installations')).toBeNull();
  });

  test('configured through server variables: no Connect and no Disconnect', async () => {
    mocks.getGithubAppStatus.mockReturnValue(
      okAsync({
        configured: true,
        source: 'environment',
        appId: '5690396',
        slug: null,
        installUrl: null,
      }),
    );
    render(<GithubAppSettings />);

    expect(await screen.findByTestId('github-app-source')).toHaveTextContent('Server variables');
    expect(screen.queryByTestId('github-app-existing-open')).toBeNull();
    expect(screen.queryByTestId('github-app-disconnect')).toBeNull();
  });
});
