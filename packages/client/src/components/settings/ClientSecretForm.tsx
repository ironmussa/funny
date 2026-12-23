import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { GithubAppStatus } from '@/lib/api/github-app';
import { toastError } from '@/lib/toast-error';

/**
 * The one thing the connected App lacks for people to connect their account:
 * its client secret, and the address GitHub returns them to. The App's ID and
 * private key are on the server already, so they are not asked for again.
 */
export function ClientSecretForm({ app, onSaved }: { app: GithubAppStatus; onSaved: () => void }) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const openSettings = t('githubConnect.secretStepOpen', 'Open the App’s settings on GitHub.');
  const callbackUrl = `${window.location.origin}/github/callback`;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!app.appId) return;
    setBusy(true);
    const result = await api.connectExistingGithubApp({
      appId: app.appId,
      clientSecret: secret.trim(),
    });
    setBusy(false);
    if (result.isErr()) {
      toastError(result.error);
      return;
    }
    toast.success(t('githubConnect.secretSaved', 'Client secret saved. Now connect your account.'));
    onSaved();
  };

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => void save(event)}
      data-testid="github-client-secret-form"
    >
      <ol className="text-muted-foreground list-decimal space-y-1 pl-4 text-xs">
        <li>
          {app.settingsUrl ? (
            <a
              href={app.settingsUrl}
              target="_blank"
              rel="noreferrer"
              className="underline"
              data-testid="github-client-secret-settings"
            >
              {openSettings}
            </a>
          ) : (
            openSettings
          )}
        </li>
        <li>
          {t(
            'githubConnect.secretStepRedirect',
            'Under General, add this address as a Redirect URI and save the changes:',
          )}
          <span className="ml-1 inline-flex items-center gap-1">
            <code>{callbackUrl}</code>
            <CopyButton
              type="button"
              value={callbackUrl}
              data-testid="github-client-secret-copy-url"
            />
          </span>
        </li>
        <li>
          {t(
            'githubConnect.secretStepCreate',
            'Under Credentials, press “New secret” and copy it: GitHub shows it only once.',
          )}
        </li>
      </ol>
      <div className="flex gap-2">
        <Input
          type="password"
          className="w-72"
          placeholder={t('githubConnect.secretPlaceholder', 'Client secret')}
          aria-label={t('githubConnect.secretPlaceholder', 'Client secret')}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          autoComplete="off"
          data-testid="github-client-secret-input"
        />
        <Button
          type="submit"
          size="sm"
          disabled={busy || !secret.trim()}
          data-testid="github-client-secret-save"
        >
          {t('common.save', 'Save')}
        </Button>
      </div>
    </form>
  );
}
