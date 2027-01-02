import type { AgentExecutionProfileResponse } from '@funny/shared';
import {
  ACCOUNT_PROVIDERS,
  type AccountProvider,
  type ProviderAccount,
} from '@funny/shared/provider-account';
import { PROVIDER_DESCRIPTORS } from '@funny/shared/provider-descriptors';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ProviderSetupDialog } from '@/components/ProviderSetupDialog';
import { ProviderSignInDialog } from '@/components/ProviderSignInDialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { useRunnerProviders } from '@/data/runner/hooks';
import { refreshRunnerProviders, setActiveBuiltins } from '@/data/runner/queries';
import { isProviderOff } from '@/hooks/use-runner-provider-groups';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { api } from '@/lib/api';
import { systemApi } from '@/lib/api/system';

import { SettingsSection } from './SettingRow';

interface AccountRow {
  provider: AccountProvider;
  profileId?: string;
  profileName?: string;
}

const rowKey = (row: AccountRow) => `${row.provider}${row.profileId ? `-${row.profileId}` : ''}`;

/** The Claude, Codex and Grok accounts of the user's runner, and each one's Claude profiles. */
export function ProviderAccounts() {
  const { t } = useTranslation();
  const profiles = useClaudeProfiles();
  // Bumped after a setup, which every row of that provider depends on.
  const [revision, setRevision] = useState(0);

  const rows: AccountRow[] = ACCOUNT_PROVIDERS.flatMap((provider) => [
    { provider },
    ...(provider === 'claude'
      ? profiles.map((profile) => ({
          provider,
          profileId: profile.id,
          profileName: profile.name,
        }))
      : []),
  ]);

  return (
    <>
      <SettingsSection settingId="providers.accounts">
        {t('providerAccounts.title', 'Accounts')}
      </SettingsSection>
      <p className="text-muted-foreground px-1 pb-2 text-sm">
        {t(
          'providerAccounts.description',
          'The accounts your default runner signs in with. Turning a provider off hides it from the model picker. Claude and Codex threads go on; Grok threads do not start until you turn it on again.',
        )}
      </p>
      <div className="settings-card divide-border mb-4 divide-y">
        {rows.map((row) => (
          <AccountLine
            key={rowKey(row)}
            row={row}
            revision={revision}
            onSetupEnded={() => setRevision((value) => value + 1)}
          />
        ))}
      </div>
    </>
  );
}

function useClaudeProfiles(): AgentExecutionProfileResponse[] {
  const [profiles, setProfiles] = useState<AgentExecutionProfileResponse[]>([]);
  useEffect(() => {
    let stopped = false;
    void (async () => {
      const result = await api.listAgentExecutionProfiles();
      if (!stopped && result.isOk()) {
        setProfiles(result.value.profiles.filter((profile) => profile.provider === 'claude'));
      }
    })();
    return () => {
      stopped = true;
    };
  }, []);
  return profiles;
}

/** The account of a row, read again when `revision` changes. */
function useAccount({ provider, profileId }: AccountRow, revision: number) {
  const [account, setAccount] = useState<ProviderAccount | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const result = await systemApi.providerAccount(provider, { profileId });
    if (result.isOk()) {
      setAccount(result.value);
      setError(null);
    } else setError(result.error.message);
  }, [provider, profileId]);

  useEffect(() => {
    let stopped = false;
    void (async () => {
      const result = await systemApi.providerAccount(provider, { profileId });
      if (stopped) return;
      if (result.isOk()) {
        setAccount(result.value);
        setError(null);
      } else setError(result.error.message);
    })();
    return () => {
      stopped = true;
    };
  }, [provider, profileId, revision]);

  return { account, setAccount, error, reload };
}

const INSTALL_POLL_MS = 1500;

/**
 * Whether the runner is installing the provider now, asked while `watch` is set:
 * an install goes on after its dialog is closed. `onEnd` runs when it ends.
 */
function useInstallInProgress(
  provider: AccountProvider,
  watch: boolean,
  revision: number,
  onEnd: () => void,
): boolean {
  const [installing, setInstalling] = useState(false);
  const ended = useStableCallback(onEnd);

  useEffect(() => {
    if (!watch) return;
    let stopped = false;
    let seen = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      const result = await systemApi.providerSetupStatus(provider);
      if (stopped) return;
      const now = result.isOk() && result.value.state === 'installing';
      setInstalling(now);
      if (now) {
        seen = true;
        timer = setTimeout(poll, INSTALL_POLL_MS);
      } else if (seen) ended();
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      setInstalling(false);
    };
  }, [provider, watch, revision, ended]);

  return installing;
}

function AccountLine({
  row,
  revision,
  onSetupEnded,
}: {
  row: AccountRow;
  revision: number;
  onSetupEnded: () => void;
}) {
  const { t } = useTranslation();
  const { provider, profileId, profileName } = row;
  const { account, setAccount, error, reload } = useAccount(row, revision);
  const [signingIn, setSigningIn] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const label = PROVIDER_DESCRIPTORS[provider].label;
  const key = rowKey(row);
  const installing = useInstallInProgress(
    provider,
    !profileId && !settingUp && account?.state === 'not-installed',
    revision,
    () => {
      onSetupEnded();
      void refreshRunnerProviders();
    },
  );

  async function signOut() {
    setSigningOut(true);
    const result = await systemApi.signOutProvider(provider, { profileId });
    setSigningOut(false);
    setConfirming(false);
    if (result.isOk()) {
      setAccount(result.value);
      void refreshRunnerProviders();
    } else toast.error(result.error.message);
  }

  return (
    <div className="flex items-center gap-3 px-4 py-3.5" data-testid={`provider-account-${key}`}>
      <div className={profileId ? 'min-w-0 flex-1 pl-4' : 'min-w-0 flex-1'}>
        <span className="text-sm font-medium">{profileName ?? label}</span>
        <p
          className="text-muted-foreground truncate text-xs"
          data-testid={`provider-account-state-${key}`}
        >
          {error ?? <AccountSummary account={account} installing={installing} />}
        </p>
      </div>
      <AccountAction
        state={account?.state}
        rowKey={key}
        // One executable serves every profile: only the provider's own row installs it.
        onInstall={profileId || installing ? undefined : () => setSettingUp(true)}
        onSignIn={() => setSigningIn(true)}
        onSignOut={() => setConfirming(true)}
      />
      {!profileId && <EnableSwitch provider={provider} label={label} />}

      {settingUp && (
        <ProviderSetupDialog
          provider={provider}
          label={label}
          onClose={() => {
            setSettingUp(false);
            onSetupEnded();
          }}
        />
      )}
      {signingIn && (
        <ProviderSignInDialog
          provider={provider}
          target={{ profileId }}
          accountName={profileName}
          onClose={() => {
            setSigningIn(false);
            void reload();
          }}
        />
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('providerAccounts.signOutTitle', 'Sign out of {{provider}}?', {
          provider: profileName ? `${label} (${profileName})` : label,
        })}
        description={t(
          'providerAccounts.signOutDescription',
          'Every tool that shares this login on the runner is signed out too, and agents running on it may fail.',
        )}
        confirmLabel={t('providerAccounts.signOut', 'Sign out')}
        cancelLabel={t('common.cancel', 'Cancel')}
        loading={signingOut}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void signOut()}
      />
    </div>
  );
}

/** Sign out of a session; sign in where there is none; install what the runner lacks. */
function AccountAction({
  state,
  rowKey,
  onInstall,
  onSignIn,
  onSignOut,
}: {
  state: ProviderAccount['state'] | undefined;
  rowKey: string;
  onInstall?: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  if (!state) return null;
  if (state === 'not-installed') {
    if (!onInstall) return null;
    return (
      <Button onClick={onInstall} data-testid={`provider-account-install-${rowKey}`}>
        {t('providerAccounts.install', 'Install')}
      </Button>
    );
  }
  if (state === 'signed-in') {
    return (
      <Button
        variant="outline"
        onClick={onSignOut}
        data-testid={`provider-account-sign-out-${rowKey}`}
      >
        {t('providerAccounts.signOut', 'Sign out')}
      </Button>
    );
  }
  return (
    <Button onClick={onSignIn} data-testid={`provider-account-sign-in-${rowKey}`}>
      {t('providerAccounts.signIn', 'Sign in')}
    </Button>
  );
}

function AccountSummary({
  account,
  installing,
}: {
  account: ProviderAccount | null;
  installing: boolean;
}) {
  const { t } = useTranslation();
  if (!account) return <>{t('providerAccounts.checking', 'Checking…')}</>;
  if (installing) return <>{t('providerAccounts.state.installing', 'Installing on the runner…')}</>;
  const text = {
    'signed-in': t('providerAccounts.state.signedIn', 'Signed in'),
    'signed-out': t('providerAccounts.state.signedOut', 'Signed out'),
    configured: t('providerAccounts.state.configured', 'Configured with an API key or token'),
    'not-installed': t('providerAccounts.state.notInstalled', 'Not installed on the runner'),
    unknown: t('providerAccounts.state.unknown', 'Could not check the session'),
  }[account.state];
  return <>{[text, account.email, account.plan].filter(Boolean).join(' · ')}</>;
}

function EnableSwitch({ provider, label }: { provider: AccountProvider; label: string }) {
  const { t } = useTranslation();
  const { activeBuiltins } = useRunnerProviders();
  const [pending, setPending] = useState(false);
  const enabled = !isProviderOff(provider, activeBuiltins);

  async function toggle(next: boolean) {
    setPending(true);
    const result = await systemApi.setBuiltinEnabled(provider, next);
    setPending(false);
    if (result.isOk()) setActiveBuiltins(result.value.active);
    else toast.error(result.error.message);
  }

  return (
    <Switch
      checked={enabled}
      onCheckedChange={(next) => void toggle(next)}
      disabled={pending}
      aria-label={t('providerAccounts.enable', 'Offer {{provider}} in the model picker', {
        provider: label,
      })}
      data-testid={`builtin-toggle-${provider}`}
    />
  );
}
