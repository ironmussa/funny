import { isAccountProvider } from '@funny/shared/provider-account';
import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderSignInDialog } from '@/components/ProviderSignInDialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { refreshRunnerProviders } from '@/data/runner/queries';
import { systemApi, type ProviderSetupStatus } from '@/lib/api/system';
import { openProviderLoginTerminal } from '@/lib/open-terminal-tab';

function stateText(t: TFunction, state: ProviderSetupStatus['state']): string {
  return {
    missing: t(
      'providerSetup.state.missing',
      'No executable was found on this runner. Install it to continue setup.',
    ),
    bundled: t(
      'providerSetup.state.bundled',
      'An integrated SDK is available. You can install the standalone CLI for terminal login and troubleshooting.',
    ),
    installed: t('providerSetup.state.installed', 'The executable is installed on this runner.'),
    installing: t(
      'providerSetup.state.installing',
      'Installing on the runner… You can close this dialog; installation will continue.',
    ),
    failed: t('providerSetup.state.failed', 'Installation did not complete. You can retry.'),
    manual: t(
      'providerSetup.state.manual',
      'This provider requires manual setup. Follow its installation instructions on the runner or configure its extension in Settings → Providers.',
    ),
  }[state];
}

/** `inFunny`: the provider signs in with funny's own dialog, not in a terminal. */
function authText(t: TFunction, auth: ProviderSetupStatus['auth'], inFunny: boolean): string {
  if (auth === 'connected')
    return t('providerSetup.auth.connected', 'Connected. You can close this dialog.');
  if (auth === 'configured')
    return t(
      'providerSetup.auth.configured',
      'Credentials are configured. You can close this dialog.',
    );
  if (inFunny) return t('providerSetup.auth.signIn', 'Sign in to continue.');
  if (auth === 'required')
    return t(
      'providerSetup.auth.terminal',
      'Sign in to continue. Funny will open the login process in its terminal.',
    );
  return t(
    'providerSetup.auth.unverified',
    'Open the terminal to sign in. This provider does not support automatic session verification.',
  );
}

export function ProviderSetupDialog({
  provider,
  label,
  projectId,
  onClose,
  reauthenticate = false,
}: {
  provider: string;
  label: string;
  projectId?: string | null;
  onClose: () => void;
  reauthenticate?: boolean;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<ProviderSetupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      const result = await systemApi.providerSetupStatus(provider, projectId);
      if (cancelled) return;
      if (result.isErr()) {
        setError(result.error.message);
        return;
      }
      setError(null);
      setStatus(result.value);
      if (result.value.state === 'installing') timer = setTimeout(poll, 1500);
      if (result.value.state === 'installed') void refreshRunnerProviders();
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [provider, projectId, revision]);

  async function install() {
    setPending(true);
    setError(null);
    const result = await systemApi.installProviderTool(provider, projectId);
    setPending(false);
    if (result.isErr()) {
      setError(result.error.message);
      return;
    }
    setStatus(result.value);
    setRevision((value) => value + 1);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t('providerSetup.title', 'Configure {{provider}}', { provider: label })}
          </DialogTitle>
          <DialogDescription>
            {projectId
              ? t(
                  'providerSetup.descriptionProject',
                  "Check and install this provider on your project's runner.",
                )
              : t(
                  'providerSetup.descriptionDefault',
                  'Check and install this provider on your default runner.',
                )}
          </DialogDescription>
        </DialogHeader>
        <p role="status" className="text-sm">
          {status ? stateText(t, status.state) : t('providerSetup.checking', 'Checking runner…')}
        </p>
        {(error || status?.error) && (
          <p role="alert" className="text-destructive text-sm">
            {error || status?.error}
          </p>
        )}
        {status?.path && <ClaudeExecutableDetails status={status} />}
        {status?.state === 'installed' && (
          <p className="text-sm">
            {reauthenticate
              ? t('thread.providerAuthExpired')
              : authText(t, status.auth, isAccountProvider(provider))}
          </p>
        )}
        {provider === 'pi' && (reauthenticate || status?.auth === 'required') && (
          <p className="text-sm">
            {status?.loginCommand
              ? t(
                  'providerSetup.piSignIn',
                  'Connect Pi, then type /login in the terminal and choose your provider. After signing in, return to your message.',
                )
              : t(
                  'providerSetup.piInstall',
                  'Install Pi to sign in, then connect and type /login in the terminal to choose your provider.',
                )}
          </p>
        )}
        <SetupActions
          status={status}
          pending={pending}
          projectId={projectId}
          label={label}
          reauthenticate={reauthenticate}
          onCheck={() => setRevision((value) => value + 1)}
          onInstall={install}
          onClose={onClose}
          onSignIn={isAccountProvider(provider) ? () => setSigningIn(true) : undefined}
        />
        <SetupSignIn
          provider={provider}
          projectId={projectId}
          open={signingIn}
          onClose={() => {
            setSigningIn(false);
            setRevision((value) => value + 1);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function sourceText(t: TFunction, source: ProviderSetupStatus['source']): string {
  if (!source) return t('providerSetup.unknown', 'Unknown');
  return {
    env: 'CLAUDE_BINARY_PATH',
    'beside-executable': t('providerSetup.sources.besideExecutable', 'Beside the funny executable'),
    user: t('providerSetup.sources.user', 'Your own install'),
    funny: t('providerSetup.sources.funny', 'Installed by funny'),
  }[source];
}

/** Which Claude Code the runner uses: path, version, where it came from, and what it cannot run. */
function ClaudeExecutableDetails({ status }: { status: ProviderSetupStatus }) {
  const { t } = useTranslation();
  const dropped = status.droppedModels ?? [];
  return (
    <div className="space-y-2 text-sm" data-testid="provider-setup-executable">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">{t('providerSetup.version', 'Version')}</dt>
        <dd data-testid="provider-setup-executable-version">
          {status.version ?? t('providerSetup.unknown', 'Unknown')}
        </dd>
        <dt className="text-muted-foreground">{t('providerSetup.source', 'Source')}</dt>
        <dd data-testid="provider-setup-executable-source">{sourceText(t, status.source)}</dd>
        <dt className="text-muted-foreground">{t('providerSetup.path', 'Path')}</dt>
        <dd className="font-mono break-all" data-testid="provider-setup-executable-path">
          {status.path}
        </dd>
      </dl>
      {status.warning && (
        <p
          role="alert"
          className="text-status-warning"
          data-testid="provider-setup-executable-warning"
        >
          {status.warning}
        </p>
      )}
      {dropped.length > 0 && (
        <div data-testid="provider-setup-executable-dropped">
          <p className="text-muted-foreground">
            {t('providerSetup.dropped', 'Not offered on this runner until Claude Code is updated:')}
          </p>
          <ul className="list-disc pl-5">
            {dropped.map((d) => (
              <li key={d.model} data-testid={`provider-setup-dropped-${d.model}`}>
                {t(
                  'providerSetup.droppedModel',
                  '{{model}} needs Claude Code {{version}} or newer',
                  { model: d.model, version: d.needs },
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function SetupActions({
  status,
  pending,
  projectId,
  label,
  reauthenticate,
  onCheck,
  onInstall,
  onClose,
  onSignIn,
}: {
  status: ProviderSetupStatus | null;
  pending: boolean;
  projectId?: string | null;
  label: string;
  reauthenticate: boolean;
  onCheck: () => void;
  onInstall: () => Promise<void>;
  onClose: () => void;
  onSignIn?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end gap-2">
      <Button variant="outline" disabled={pending} onClick={onCheck}>
        {t('providerSetup.checkAgain', 'Check again')}
      </Button>
      <ConnectActions
        status={status}
        reauthenticate={reauthenticate}
        projectId={projectId}
        label={label}
        onSignIn={onSignIn}
        onClose={onClose}
      />
      <InstallAction status={status} pending={pending} onInstall={onInstall} />
    </div>
  );
}

/** The in-funny sign-in, opened from the setup dialog. */
function SetupSignIn({
  provider,
  projectId,
  open,
  onClose,
}: {
  provider: string;
  projectId?: string | null;
  open: boolean;
  onClose: () => void;
}) {
  if (!open || !isAccountProvider(provider)) return null;
  return (
    <ProviderSignInDialog
      provider={provider}
      target={{ projectId: projectId ?? undefined }}
      onClose={onClose}
    />
  );
}

/** Sign in: in funny for the providers that allow it, in a terminal for all. */
function ConnectActions({
  status,
  reauthenticate,
  projectId,
  label,
  onSignIn,
  onClose,
}: {
  status: ProviderSetupStatus | null;
  reauthenticate: boolean;
  projectId?: string | null;
  label: string;
  onSignIn?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  if (!status) return null;
  const signedIn = status.auth === 'connected' || status.auth === 'configured';
  if (signedIn && !reauthenticate) return null;
  const terminal = status.loginCommand && projectId;
  const connect = t('providerSetup.connect', 'Connect {{provider}}', { provider: label });
  return (
    <>
      {terminal && (
        <Button
          variant={onSignIn ? 'ghost' : 'default'}
          data-testid="provider-setup-terminal"
          onClick={() => {
            openProviderLoginTerminal({
              projectId,
              command: status.loginCommand!,
              shell: status.loginShell ?? 'default',
              label: connect,
            });
            onClose();
          }}
        >
          {onSignIn ? t('providerSetup.useTerminal', 'Use the terminal') : connect}
        </Button>
      )}
      {onSignIn && status.state === 'installed' && (
        <Button data-testid="provider-setup-sign-in" onClick={onSignIn}>
          {connect}
        </Button>
      )}
    </>
  );
}

function installLabel(t: TFunction, state: ProviderSetupStatus['state']): string {
  if (state === 'failed') return t('providerSetup.retryInstall', 'Retry installation');
  // Shown for an installed executable only when it is too old.
  if (state === 'installed')
    return t('providerSetup.installNewer', 'Install a newer version on runner');
  return t('providerSetup.install', 'Install on runner');
}

function InstallAction({
  status,
  pending,
  onInstall,
}: {
  status: ProviderSetupStatus | null;
  pending: boolean;
  onInstall: () => Promise<void>;
}) {
  const { t } = useTranslation();
  if (!status?.installable) return null;
  // An installed executable that is too old can still be replaced by funny's own copy.
  if (status.state === 'installed' && !status.updateOffered) return null;
  const installing = pending || status.state === 'installing';
  const label = installLabel(t, status.state);
  return (
    <Button
      data-testid="provider-setup-install"
      disabled={installing}
      onClick={() => void onInstall()}
    >
      {installing ? t('providerSetup.installing', 'Installing…') : label}
    </Button>
  );
}
