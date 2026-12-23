import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';

import { GithubStep } from '@/components/github-connect/GithubStep';
import { useGithubStep } from '@/components/github-connect/use-github-step';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { disconnectGithub } from '@/data/github-connection/actions';
import { refreshGithubConnection } from '@/data/github-connection/queries';
import { toDomainError } from '@/data/query-client';
import { api } from '@/lib/api';
import type { GithubAppStatus } from '@/lib/api/github-app';
import { toastError } from '@/lib/toast-error';
import { useAuthStore } from '@/stores/auth-store';

import { SettingAnchor, SettingsSection } from './SettingRow';

/** The page a trip started here comes back to. */
const THIS_PAGE = '/preferences/github';

/**
 * Preferences > GitHub (openspec github-app-one-click-connect), in two sections
 * that read alike but are not: "Your account" is the user's own access (their
 * connection, with the one step it lacks, or a personal access token), and
 * "GitHub App of this server", for an admin only, is what the whole server uses.
 */
export function GithubAppSettings({ tokenSection }: { tokenSection?: ReactNode }) {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const { app, reload } = useGithubApp(isAdmin);
  const editable = !!app && app.source !== 'environment';
  const lacksSecret = !!app?.configured && app.userConnections === false;
  // Open by itself while the secret is missing, until the admin says otherwise.
  const [formChoice, setFormChoice] = useState<boolean | null>(null);
  const secretField = useRef<HTMLInputElement>(null);
  const addClientSecret = () => {
    flushSync(() => setFormChoice(true));
    secretField.current?.focus();
  };
  return (
    <div className="space-y-4" data-testid="github-app-settings">
      <div>
        <h3 className="text-sm font-semibold">GitHub</h3>
        <p className="text-muted-foreground text-xs">
          Sandboxes, the issue factory and the issue tools work on GitHub with short-lived tokens
          for one repository. Your own access decides what they can do there.
        </p>
      </div>
      <section className="space-y-3" data-testid="github-account-section">
        <SectionTitle
          title="Your account"
          description="Your own access to GitHub. Only you use it: connect your account, or save a personal access token."
        />
        <AccountCard onAddClientSecret={editable ? addClientSecret : null} />
        {tokenSection}
      </section>
      {app && (
        <section className="mt-8 space-y-3" data-testid="github-app-section">
          <SectionTitle
            title="GitHub App of this server"
            description="What the whole server uses to reach repositories. An admin sets it up once, for everybody."
          />
          {app.configured && <ConnectedApp status={app} onChanged={reload} />}
          {app.error && (
            <p className="text-destructive text-xs" data-testid="github-app-error">
              {app.error}
            </p>
          )}
          {editable && (
            <ExistingAppForm
              key={app.appId ?? 'none'}
              connected={app.configured ? app : null}
              open={formChoice ?? lacksSecret}
              onOpenChange={setFormChoice}
              secretField={secretField}
              onConnected={reload}
            />
          )}
        </section>
      )}
    </div>
  );
}

function SectionTitle({ title, description }: { title: string; description: string }) {
  return (
    <div>
      <SettingsSection settingId={null}>{title}</SettingsSection>
      <p className="text-muted-foreground text-xs">{description}</p>
    </div>
  );
}

/** The deployment's App, which only an admin may read. */
function useGithubApp(isAdmin: boolean) {
  const [app, setApp] = useState<GithubAppStatus | null>(null);
  const load = useCallback(
    () =>
      api.getGithubAppStatus().then((result) => {
        setApp(result.isOk() ? result.value : { configured: false, source: 'none' as const });
      }),
    [],
  );
  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);
  const reload = () => {
    void load();
    refreshGithubConnection();
  };
  return { app, reload };
}

/** The user's own connection: its next step, or the connected account. */
function AccountCard({
  onAddClientSecret,
}: {
  /** Go to the App's client secret below; null when it cannot be edited here. */
  onAddClientSecret: (() => void) | null;
}) {
  const { data: status, isError, error, refetch } = useGithubStep();
  const [busy, setBusy] = useState(false);
  const disconnect = () => {
    setBusy(true);
    void disconnectGithub()
      .orTee((error) => toastError(error))
      .match(
        () => setBusy(false),
        () => setBusy(false),
      );
  };
  return (
    <SettingAnchor
      settingId="github.connection"
      className="border-border/50 space-y-3 rounded-lg border p-4"
    >
      {status && (
        <GithubStep status={status} returnTo={THIS_PAGE} onAddClientSecret={onAddClientSecret} />
      )}
      {!status && !isError && <LoadingState />}
      {!status && isError && (
        <div className="flex items-center gap-2 text-xs" data-testid="github-connection-error">
          <span className="text-muted-foreground">
            {toDomainError(error).friendlyMessage ?? 'Your GitHub connection could not be read.'}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void refetch()}
            data-testid="github-connection-retry"
          >
            Try again
          </Button>
        </div>
      )}
      {status?.connection === 'active' && (
        <Button
          size="sm"
          variant="outline"
          onClick={disconnect}
          disabled={busy}
          data-testid="github-connection-disconnect"
        >
          Disconnect my account
        </Button>
      )}
    </SettingAnchor>
  );
}

function ConnectedApp({ status, onChanged }: { status: GithubAppStatus; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const disconnect = async () => {
    setBusy(true);
    const result = await api.disconnectGithubApp();
    setBusy(false);
    if (result.isErr()) {
      toast.error('Could not disconnect the GitHub App');
      return;
    }
    toast.success('GitHub App disconnected. Delete it on GitHub too.');
    onChanged();
  };
  const fromEnvironment = status.source === 'environment';
  return (
    <div
      className="border-border/50 space-y-3 rounded-lg border p-4"
      data-testid="github-app-connected"
    >
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">{status.slug ?? `App ${status.appId}`}</span>
        <Badge size="xs" variant="secondary" data-testid="github-app-source">
          {fromEnvironment ? 'Server variables' : 'Connected'}
        </Badge>
      </div>
      {status.owner && <p className="text-muted-foreground text-xs">Owned by {status.owner}</p>}
      <p className="text-muted-foreground text-xs">
        Install it on the repositories sandboxes will work on. Choose “Only select repositories”.
      </p>
      <OriginNotice status={status} />
      <PermissionNotices status={status} />
      <div className="flex gap-2">
        {status.installUrl && (
          <Button
            size="sm"
            data-testid="github-app-install"
            render={<a href={status.installUrl} target="_blank" rel="noreferrer" />}
          >
            Install on repositories
          </Button>
        )}
        {!fromEnvironment && (
          <Button
            size="sm"
            variant="outline"
            onClick={disconnect}
            disabled={busy}
            data-testid="github-app-disconnect"
          >
            Disconnect App
          </Button>
        )}
      </div>
      {fromEnvironment && (
        <p className="text-muted-foreground text-xs">
          Configured through GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY on the server.
          {!status.userConnections &&
            ' Set GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET too for people to connect their account.'}
        </p>
      )}
    </div>
  );
}

/** The App was created from another address: GitHub refuses to return to this one. */
function OriginNotice({ status }: { status: GithubAppStatus }) {
  const here = window.location.origin;
  if (!status.createdOrigin || status.createdOrigin === here) return null;
  return (
    <Alert data-testid="github-app-origin-mismatch">
      <AlertDescription>
        <p className="text-xs">
          This App was created from {status.createdOrigin}. To connect accounts from {here}, add
          <code className="mx-1">{`${here}/github/callback`}</code>to its callback URLs.
          {status.settingsUrl && (
            <a
              href={status.settingsUrl}
              target="_blank"
              rel="noreferrer"
              className="ml-1 underline"
              data-testid="github-app-origin-settings"
            >
              Open the App’s settings
            </a>
          )}
        </p>
      </AlertDescription>
    </Alert>
  );
}

/**
 * What keeps the issue factory from publishing its regression proof check: a
 * permission the App lacks, or an installation that has not accepted it yet.
 */
function PermissionNotices({ status }: { status: GithubAppStatus }) {
  const missing = status.missingPermissions ?? [];
  const pending = status.pendingInstallations ?? [];
  if (missing.length === 0 && pending.length === 0) return null;
  const settingsLink = status.settingsUrl ? (
    <a
      href={status.settingsUrl}
      target="_blank"
      rel="noreferrer"
      className="ml-1 underline"
      data-testid="github-app-missing-permissions-settings"
    >
      Open the App’s settings
    </a>
  ) : null;
  return (
    <>
      {missing.length > 0 && (
        <Alert data-testid="github-app-missing-permissions">
          <AlertDescription>
            <div className="space-y-1 text-xs">
              <p>
                The App lacks {missing.join(', ')}. The issue factory needs
                <code className="mx-1">checks: write</code>to publish its regression proof check,
                and never enables auto-merge without it.
              </p>
              <p>
                Add it under Permissions in the App’s settings, then accept the new permission on
                each installation.
                {settingsLink}
              </p>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {missing.length === 0 && pending.length > 0 && (
        <Alert data-testid="github-app-pending-installations">
          <AlertDescription>
            <div className="space-y-1 text-xs">
              <p>
                These installations have not accepted the App’s current permissions:{' '}
                {pending.join(', ')}. Until their owner accepts them, the issue factory cannot
                publish its regression proof check there and never enables auto-merge.
              </p>
              <p>
                The owner accepts them from the installation’s page on GitHub (Settings &gt;
                Applications &gt; Installed GitHub Apps).
              </p>
            </div>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

/**
 * Connect an App that already exists on GitHub with its App ID and a private
 * key generated in its settings (pasted, or read from the downloaded .pem).
 * The key goes to the server only, which checks it with GitHub and stores it
 * encrypted; it is never shown again.
 */
function ExistingAppForm({
  connected,
  open,
  onOpenChange,
  secretField,
  onConnected,
}: {
  /** The App connected now: its client secret alone can be added. */
  connected: GithubAppStatus | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  secretField: Ref<HTMLInputElement>;
  onConnected: () => void;
}) {
  const lacksSecret = connected?.userConnections === false;
  if (open) {
    return (
      <ExistingAppFields
        initialAppId={(lacksSecret && connected.appId) || ''}
        connectedAppId={connected?.appId}
        settingsUrl={connected?.settingsUrl}
        secretField={secretField}
        onConnected={onConnected}
        onClose={() => onOpenChange(false)}
      />
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground text-xs">Already have a GitHub App?</span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => onOpenChange(true)}
        data-testid="github-app-existing-open"
      >
        Use an existing App
      </Button>
    </div>
  );
}

function ExistingAppFields({
  initialAppId,
  connectedAppId,
  settingsUrl,
  secretField,
  onConnected,
  onClose,
}: {
  initialAppId: string;
  connectedAppId?: string;
  settingsUrl?: string | null;
  secretField: Ref<HTMLInputElement>;
  onConnected: () => void;
  onClose: () => void;
}) {
  const [appId, setAppId] = useState(initialAppId);
  const [clientSecret, setClientSecret] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [busy, setBusy] = useState(false);

  const readKeyFile = async (file: File | undefined) => {
    if (file) setPrivateKey(await file.text());
  };

  const submit = async () => {
    setBusy(true);
    const result = await api.connectExistingGithubApp({
      appId: appId.trim(),
      privateKey: privateKey.trim() || undefined,
      clientSecret: clientSecret.trim() || undefined,
    });
    setBusy(false);
    if (result.isErr()) {
      toast.error(result.error.message || 'Could not connect the GitHub App');
      return;
    }
    onClose();
    toast.success('GitHub App connected.');
    onConnected();
  };

  // The connected App's key is on the server: only its secret is missing.
  const secretAlone = appId.trim() === connectedAppId && !!clientSecret.trim();
  const complete = /^\d+$/.test(appId.trim()) && (!!privateKey.trim() || secretAlone);

  return (
    <div className="space-y-2" data-testid="github-app-existing-form">
      <p className="text-muted-foreground text-xs">
        On GitHub, open the App’s settings: the App ID is on its General page, and “Generate a
        private key” under Private keys downloads a .pem file. The client secret, also there, lets
        people connect their own account; add
        <code className="mx-1">{`${window.location.origin}/github/callback`}</code>to the App’s
        callback URLs for that. funny checks them with GitHub and keeps them encrypted.
        {settingsUrl && (
          <a
            href={settingsUrl}
            target="_blank"
            rel="noreferrer"
            className="ml-1 underline"
            data-testid="github-app-existing-settings"
          >
            Open the App’s settings on GitHub
          </a>
        )}
      </p>
      <Input
        className="w-56"
        inputMode="numeric"
        placeholder="App ID, e.g. 123456"
        value={appId}
        onChange={(e) => setAppId(e.target.value)}
        data-testid="github-app-existing-app-id"
      />
      <Textarea
        size="xs"
        mono
        rows={6}
        placeholder="-----BEGIN RSA PRIVATE KEY-----"
        value={privateKey}
        onChange={(e) => setPrivateKey(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        data-testid="github-app-existing-private-key"
      />
      <Input
        type="file"
        accept=".pem"
        className="w-72"
        onChange={(e) => void readKeyFile(e.target.files?.[0])}
        data-testid="github-app-existing-key-file"
      />
      <Input
        ref={secretField}
        type="password"
        className="w-72"
        placeholder="Client secret"
        value={clientSecret}
        onChange={(e) => setClientSecret(e.target.value)}
        autoComplete="off"
        data-testid="github-app-existing-client-secret"
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={submit}
          disabled={busy || !complete}
          data-testid="github-app-existing-connect"
        >
          Connect App
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onClose}
          disabled={busy}
          data-testid="github-app-existing-cancel"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
