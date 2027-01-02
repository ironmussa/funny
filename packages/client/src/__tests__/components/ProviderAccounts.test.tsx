import { afterEach, beforeEach, describe, expect, it, mock, vi } from 'bun:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ok } from 'neverthrow';

import { ProviderSignInDialog } from '@/components/ProviderSignInDialog';
import { ProviderAccounts } from '@/components/settings/ProviderAccounts';

const mocks = (() => ({
  account: vi.fn(),
  signOut: vi.fn(),
  start: vi.fn(),
  poll: vi.fn(),
  submit: vi.fn(),
  cancel: vi.fn(),
  profiles: vi.fn(),
  setupStatus: vi.fn(),
  install: vi.fn(),
}))();
mock.module('@/lib/api/system', () => ({
  systemApi: {
    providerAccount: mocks.account,
    signOutProvider: mocks.signOut,
    startProviderSignIn: mocks.start,
    providerSignIn: mocks.poll,
    submitProviderSignInCode: mocks.submit,
    cancelProviderSignIn: mocks.cancel,
    providerSetupStatus: mocks.setupStatus,
    installProviderTool: mocks.install,
  },
}));
mock.module('@/lib/api', () => ({ api: { listAgentExecutionProfiles: mocks.profiles } }));
mock.module('@/lib/open-terminal-tab', () => ({ openProviderLoginTerminal: vi.fn() }));
mock.module('@/data/runner/queries', () => ({
  refreshRunnerProviders: vi.fn(),
  setActiveBuiltins: vi.fn(),
}));
mock.module('@/data/runner/hooks', () => ({
  useRunnerProviders: () => ({ activeBuiltins: null }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.profiles.mockResolvedValue(
    ok({ profiles: [{ id: 'p1', name: 'Work', provider: 'claude' }] }),
  );
  mocks.account.mockImplementation((provider: string) =>
    Promise.resolve(ok({ provider, state: 'signed-in', email: 'a@example.com' })),
  );
});
afterEach(cleanup);

describe('ProviderAccounts', () => {
  it('signs one Claude profile out only after the confirmation', async () => {
    mocks.signOut.mockResolvedValue(ok({ provider: 'claude', state: 'signed-out' }));
    render(<ProviderAccounts />);

    fireEvent.click(await screen.findByTestId('provider-account-sign-out-claude-p1'));
    expect(mocks.signOut).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));

    expect(await screen.findByTestId('provider-account-sign-in-claude-p1')).toBeTruthy();
    expect(mocks.signOut).toHaveBeenCalledWith('claude', { profileId: 'p1' });
    expect(screen.getByTestId('provider-account-sign-out-claude')).toBeTruthy();
  });
});

describe('a provider the runner does not have', () => {
  const setup = { provider: 'claude', installable: true, login: 'login', auth: 'unknown' };

  it('is installed from its row, and every row of it is read again', async () => {
    mocks.account.mockImplementation((provider: string) =>
      Promise.resolve(ok({ provider, state: 'not-installed' })),
    );
    mocks.setupStatus.mockResolvedValue(ok({ ...setup, state: 'missing' }));
    mocks.install.mockResolvedValue(ok({ ...setup, state: 'installing' }));
    render(<ProviderAccounts />);

    expect(await screen.findByTestId('provider-account-install-grok')).toBeTruthy();
    await screen.findByTestId('provider-account-claude-p1');
    fireEvent.click(await screen.findByTestId('provider-account-install-claude'));
    // The profiles share the provider's executable.
    expect(screen.queryByTestId('provider-account-install-claude-p1')).toBeNull();

    const install = await screen.findByTestId('provider-setup-install');
    mocks.setupStatus.mockResolvedValue(ok({ ...setup, state: 'installed', auth: 'required' }));
    fireEvent.click(install);
    await screen.findByTestId('provider-setup-sign-in');
    expect(mocks.install).toHaveBeenCalledWith('claude', undefined);

    mocks.account.mockImplementation((provider: string) =>
      Promise.resolve(ok({ provider, state: 'signed-out' })),
    );
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(await screen.findByTestId('provider-account-sign-in-claude')).toBeTruthy();
    expect(await screen.findByTestId('provider-account-sign-in-claude-p1')).toBeTruthy();
    expect(screen.queryByTestId('provider-account-install-claude')).toBeNull();
  });

  it('follows an install that is still running when its dialog is not open', async () => {
    mocks.account.mockImplementation((provider: string) =>
      Promise.resolve(ok({ provider, state: provider === 'grok' ? 'not-installed' : 'signed-in' })),
    );
    mocks.setupStatus.mockResolvedValueOnce(ok({ ...setup, state: 'installing' }));
    mocks.setupStatus.mockResolvedValue(ok({ ...setup, state: 'installed' }));
    render(<ProviderAccounts />);

    await waitFor(() =>
      expect(screen.getByTestId('provider-account-state-grok').textContent).toBe(
        'Installing on the runner…',
      ),
    );
    expect(screen.queryByTestId('provider-account-install-grok')).toBeNull();

    mocks.account.mockImplementation((provider: string) =>
      Promise.resolve(ok({ provider, state: 'signed-out' })),
    );
    expect(await screen.findByTestId('provider-account-sign-in-grok')).toBeTruthy();
  });
});

describe('ProviderSignInDialog', () => {
  const attempt = {
    id: 'a1',
    state: 'awaiting_user',
    url: 'https://example.com/device',
    needsCode: false,
  };

  it('shows the code of a device sign-in, and cancels when closed', async () => {
    mocks.start.mockResolvedValue(ok({ id: 'a1', state: 'starting', needsCode: false }));
    mocks.poll.mockResolvedValue(ok({ attempt: { ...attempt, userCode: 'ABCD-1234' } }));
    mocks.cancel.mockResolvedValue(ok({ ok: true }));
    const onClose = vi.fn();
    render(<ProviderSignInDialog provider="codex" target={{}} onClose={onClose} />);

    expect((await screen.findByTestId('provider-sign-in-code')).textContent).toBe('ABCD-1234');
    fireEvent.click(screen.getByTestId('provider-sign-in-close'));
    expect(mocks.cancel).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('submits the code Claude gives back', async () => {
    mocks.start.mockResolvedValue(ok({ id: 'a1', state: 'starting', needsCode: false }));
    mocks.poll.mockResolvedValue(ok({ attempt: { ...attempt, needsCode: true } }));
    mocks.submit.mockResolvedValue(ok({ id: 'a1', state: 'verifying', needsCode: true }));
    render(<ProviderSignInDialog provider="claude" target={{}} onClose={vi.fn()} />);

    fireEvent.change(await screen.findByTestId('provider-sign-in-returned-code'), {
      target: { value: 'the-code' },
    });
    fireEvent.click(screen.getByTestId('provider-sign-in-submit'));
    await waitFor(() =>
      expect(mocks.submit).toHaveBeenCalledWith('claude', 'the-code', expect.anything()),
    );
  });
});
