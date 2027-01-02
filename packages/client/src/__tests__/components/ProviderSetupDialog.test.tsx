import { afterEach, beforeEach, describe, expect, it, vi, mock } from 'bun:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { err, ok } from 'neverthrow';

import { ProviderSetupDialog } from '@/components/ProviderSetupDialog';

import { mockT } from '../helpers/mock-i18n';

const mocks = (() => ({
  status: vi.fn(),
  install: vi.fn(),
  fetch: vi.fn(),
  terminal: vi.fn(),
}))();
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
}));
mock.module('@/lib/api/system', () => ({
  systemApi: { providerSetupStatus: mocks.status, installProviderTool: mocks.install },
}));
mock.module('@/data/runner/queries', () => ({ refreshRunnerProviders: mocks.fetch }));
mock.module('@/lib/open-terminal-tab', () => ({ openProviderLoginTerminal: mocks.terminal }));
const missing = {
  provider: 'opencode',
  state: 'missing',
  installable: true,
  login: 'opencode',
  auth: 'unknown',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.status.mockResolvedValue(ok(missing));
});
afterEach(cleanup);

describe('ProviderSetupDialog', () => {
  it('uses the prompt project for status and installation and refreshes providers on success', async () => {
    mocks.install.mockResolvedValue(ok({ ...missing, state: 'installing' }));
    render(
      <ProviderSetupDialog
        provider="opencode"
        label="opencode"
        projectId="thread-project"
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Install on runner' }));
    expect(mocks.status).toHaveBeenCalledWith('opencode', 'thread-project');
    expect(mocks.install).toHaveBeenCalledWith('opencode', 'thread-project');
    mocks.status.mockResolvedValue(ok({ ...missing, state: 'installed' }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Install on runner' })).toBeNull();
    expect(screen.getByText(/does not support automatic session verification/)).toBeTruthy();
  });

  describe('the Claude Code a runner uses', () => {
    const claude = {
      provider: 'claude',
      state: 'installed',
      installable: true,
      login: 'claude auth login',
      auth: 'connected',
      path: '/home/u/.local/bin/claude',
      version: '2.1.353',
      source: 'user',
      droppedModels: [],
    };
    const open = () =>
      render(
        <ProviderSetupDialog provider="claude" label="Claude" projectId="p" onClose={vi.fn()} />,
      );

    it('ready: shows its path, version and source, and no install action', async () => {
      mocks.status.mockResolvedValue(ok(claude));
      open();
      expect((await screen.findByTestId('provider-setup-executable-path')).textContent).toBe(
        '/home/u/.local/bin/claude',
      );
      expect(screen.getByTestId('provider-setup-executable-version').textContent).toBe('2.1.353');
      expect(screen.getByTestId('provider-setup-executable-source').textContent).toBe(
        'Your own install',
      );
      expect(screen.queryByTestId('provider-setup-executable-warning')).toBeNull();
      expect(screen.queryByTestId('provider-setup-executable-dropped')).toBeNull();
      expect(screen.queryByTestId('provider-setup-install')).toBeNull();
    });

    it('missing: says so and offers the install', async () => {
      mocks.status.mockResolvedValue(
        ok({
          provider: 'claude',
          state: 'missing',
          installable: true,
          login: 'claude auth login',
          auth: 'unknown',
          error: 'Claude Code was not found on this runner.',
        }),
      );
      open();
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Claude Code was not found on this runner.',
      );
      expect(screen.queryByTestId('provider-setup-executable')).toBeNull();
      expect(screen.getByTestId('provider-setup-install').textContent).toBe('Install on runner');
    });

    it('old: shows the warning, the models it cannot run, and the update', async () => {
      mocks.status.mockResolvedValue(
        ok({
          ...claude,
          version: '2.1.200',
          warning: 'Claude Code 2.1.200 is older than funny supports (2.1.322).',
          droppedModels: [{ model: 'opus-5.5', needs: '2.1.280' }],
          updateOffered: true,
        }),
      );
      mocks.install.mockResolvedValue(ok({ ...claude, state: 'installing' }));
      open();
      expect(
        (await screen.findByTestId('provider-setup-executable-warning')).textContent,
      ).toContain('2.1.200');
      expect(screen.getByTestId('provider-setup-dropped-opus-5.5').textContent).toBe(
        'opus-5.5 needs Claude Code 2.1.280 or newer',
      );
      const update = screen.getByTestId('provider-setup-install');
      expect(update.textContent).toBe('Install a newer version on runner');
      fireEvent.click(update);
      await waitFor(() => expect(mocks.install).toHaveBeenCalledWith('claude', 'p'));
    });
  });

  it('allows retry after a request error', async () => {
    mocks.install.mockResolvedValueOnce(err({ message: 'Runner unavailable' }));
    render(
      <ProviderSetupDialog
        provider="opencode"
        label="opencode"
        projectId="project"
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Install on runner' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Runner unavailable');
    mocks.install.mockResolvedValue(ok({ ...missing, state: 'installed' }));
    mocks.status.mockResolvedValue(ok({ ...missing, state: 'installed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Install on runner' }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rechecks status after a read failure', async () => {
    mocks.status.mockResolvedValueOnce(err({ message: 'Runner offline' }));
    render(<ProviderSetupDialog provider="opencode" label="opencode" onClose={vi.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Runner offline');
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByRole('button', { name: 'Install on runner' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

it('opens the runner login command in the project terminal', async () => {
  const onClose = vi.fn();
  mocks.status.mockResolvedValue(
    ok({
      ...missing,
      state: 'installed',
      auth: 'required',
      loginCommand: 'runner-login-command',
      loginShell: 'bash',
    }),
  );
  render(
    <ProviderSetupDialog provider="opencode" label="opencode" projectId="p1" onClose={onClose} />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Connect opencode' }));
  expect(mocks.terminal).toHaveBeenCalledWith({
    projectId: 'p1',
    command: 'runner-login-command',
    shell: 'bash',
    label: 'Connect opencode',
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('shows a verified session without asking for another login', async () => {
  mocks.status.mockResolvedValue(
    ok({ ...missing, state: 'installed', auth: 'connected', loginCommand: 'login' }),
  );
  render(
    <ProviderSetupDialog provider="opencode" label="opencode" projectId="p1" onClose={vi.fn()} />,
  );
  await screen.findByText('Connected. You can close this dialog.');
  expect(screen.queryByRole('button', { name: 'Connect opencode' })).toBeNull();
});

it('does not send a provider that signs in inside funny to the terminal', async () => {
  mocks.status.mockResolvedValue(
    ok({ ...missing, provider: 'grok', state: 'installed', auth: 'unknown' }),
  );
  render(<ProviderSetupDialog provider="grok" label="Grok" onClose={vi.fn()} />);
  await screen.findByText('Sign in to continue.');
  expect(screen.getByTestId('provider-setup-sign-in').textContent).toBe('Connect Grok');
  expect(screen.queryByText(/terminal/)).toBeNull();
});

it('guides Pi installation and opens its login terminal after installation', async () => {
  mocks.status.mockResolvedValue(
    ok({ ...missing, provider: 'pi', state: 'bundled', auth: 'required' }),
  );
  mocks.install.mockResolvedValue(
    ok({ ...missing, provider: 'pi', state: 'installed', auth: 'required' }),
  );
  render(<ProviderSetupDialog provider="pi" label="Pi" projectId="p1" onClose={vi.fn()} />);
  await screen.findByText(/Install Pi to sign in/);
  mocks.status.mockResolvedValue(
    ok({
      ...missing,
      provider: 'pi',
      state: 'installed',
      auth: 'required',
      loginCommand: 'pi-login',
      loginShell: 'bash',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Install on runner' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Pi' }));
  expect(mocks.install).toHaveBeenCalledWith('pi', 'p1');
  expect(mocks.terminal).toHaveBeenCalledWith({
    projectId: 'p1',
    command: 'pi-login',
    shell: 'bash',
    label: 'Connect Pi',
  });
});

it.each(['connected', 'configured'])(
  'allows reauthentication despite stale %s status',
  async (auth) => {
    mocks.status.mockResolvedValue(
      ok({ ...missing, state: 'installed', auth, loginCommand: 'login' }),
    );
    render(
      <ProviderSetupDialog
        provider="opencode"
        label="opencode"
        projectId="p1"
        reauthenticate
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect opencode' }));
    expect(mocks.terminal).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', command: 'login' }),
    );
    expect(screen.queryByText('Connected. You can close this dialog.')).toBeNull();
  },
);
