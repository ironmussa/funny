import { isAccountProvider } from '@funny/shared/provider-account';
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

const descriptions: Record<ProviderSetupStatus['state'], string> = {
  missing: 'No executable was found on this runner. Install it to continue setup.',
  bundled:
    'An integrated SDK is available. You can install the standalone CLI for terminal login and troubleshooting.',
  installed: 'The executable is installed on this runner.',
  installing: 'Installing on the runner… You can close this dialog; installation will continue.',
  failed: 'Installation did not complete. You can retry.',
  manual:
    'This provider requires manual setup. Follow its installation instructions on the runner or configure its extension in Settings → Providers.',
};

function authDescription(auth: ProviderSetupStatus['auth']): string {
  if (auth === 'connected') return 'Connected. You can return to your message.';
  if (auth === 'configured') return 'Credentials are configured. You can return to your message.';
  if (auth === 'required')
    return 'Sign in to continue. Funny will open the login process in its terminal.';
  return 'Open the terminal to sign in. This provider does not support automatic session verification.';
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
          <DialogTitle>Configure {label}</DialogTitle>
          <DialogDescription>
            Check and install this provider on your {projectId ? 'project’s' : 'default'} runner.
          </DialogDescription>
        </DialogHeader>
        <p role="status" className="text-sm">
          {status ? descriptions[status.state] : 'Checking runner…'}
        </p>
        {(error || status?.error) && (
          <p role="alert" className="text-destructive text-sm">
            {error || status?.error}
          </p>
        )}
        {status?.path && <ClaudeExecutableDetails status={status} />}
        {status?.state === 'installed' && (
          <p className="text-sm">
            {reauthenticate ? t('thread.providerAuthExpired') : authDescription(status.auth)}
          </p>
        )}
        {provider === 'pi' && (reauthenticate || status?.auth === 'required') && (
          <p className="text-sm">
            {status?.loginCommand
              ? 'Connect Pi, then type /login in the terminal and choose your provider. After signing in, return to your message.'
              : 'Install Pi to sign in, then connect and type /login in the terminal to choose your provider.'}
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

const SOURCE_LABELS: Record<NonNullable<ProviderSetupStatus['source']>, string> = {
  env: 'CLAUDE_BINARY_PATH',
  'beside-executable': 'Beside the funny executable',
  user: 'Your own install',
  funny: 'Installed by funny',
};

/** Which Claude Code the runner uses: path, version, where it came from, and what it cannot run. */
function ClaudeExecutableDetails({ status }: { status: ProviderSetupStatus }) {
  const dropped = status.droppedModels ?? [];
  return (
    <div className="space-y-2 text-sm" data-testid="provider-setup-executable">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Version</dt>
        <dd data-testid="provider-setup-executable-version">{status.version ?? 'Unknown'}</dd>
        <dt className="text-muted-foreground">Source</dt>
        <dd data-testid="provider-setup-executable-source">
          {status.source ? SOURCE_LABELS[status.source] : 'Unknown'}
        </dd>
        <dt className="text-muted-foreground">Path</dt>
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
            Not offered on this runner until Claude Code is updated:
          </p>
          <ul className="list-disc pl-5">
            {dropped.map((d) => (
              <li key={d.model} data-testid={`provider-setup-dropped-${d.model}`}>
                {d.model} needs Claude Code {d.needs} or newer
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
  return (
    <div className="flex justify-end gap-2">
      <Button variant="outline" disabled={pending} onClick={onCheck}>
        Check again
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
  if (!status) return null;
  const signedIn = status.auth === 'connected' || status.auth === 'configured';
  if (signedIn && !reauthenticate) return null;
  const terminal = status.loginCommand && projectId;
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
              label: `Connect ${label}`,
            });
            onClose();
          }}
        >
          {onSignIn ? 'Use the terminal' : `Connect ${label}`}
        </Button>
      )}
      {onSignIn && status.state === 'installed' && (
        <Button data-testid="provider-setup-sign-in" onClick={onSignIn}>
          Connect {label}
        </Button>
      )}
    </>
  );
}

function installLabel(state: ProviderSetupStatus['state']): string {
  if (state === 'failed') return 'Retry installation';
  // Shown for an installed executable only when it is too old.
  if (state === 'installed') return 'Install a newer version on runner';
  return 'Install on runner';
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
  if (!status?.installable) return null;
  // An installed executable that is too old can still be replaced by funny's own copy.
  if (status.state === 'installed' && !status.updateOffered) return null;
  const installing = pending || status.state === 'installing';
  const label = installLabel(status.state);
  return (
    <Button
      data-testid="provider-setup-install"
      disabled={installing}
      onClick={() => void onInstall()}
    >
      {installing ? 'Installing…' : label}
    </Button>
  );
}
