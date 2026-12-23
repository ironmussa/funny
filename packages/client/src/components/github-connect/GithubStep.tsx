import type { GithubConnectionStep } from '@funny/shared/contracts/github-connection';
/**
 * The user's one next step to connect GitHub, as the server decided it (openspec
 * github-app-one-click-connect): what is missing and the single action that
 * does it, or no action when somebody else must act. It never derives a step.
 */
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { githubConnectionApi, type GithubConnectionStatus } from '@/lib/api/github-connection';
import { toastError } from '@/lib/toast-error';
import { useUIStore } from '@/stores/ui-store';

import { CreateAppStep } from './CreateAppStep';
import { currentPage, leaveTo } from './leave-to';

interface GithubStepProps {
  status: GithubConnectionStatus;
  projectId?: string;
  /** The page a trip to GitHub ends on; the page the user is on by default. */
  returnTo?: string;
  /**
   * On the page that holds the App's settings: go to its client secret field, or
   * null when there is none to fill. Elsewhere the step opens that page.
   */
  onAddClientSecret?: (() => void) | null;
}

function authorizeText(t: TFunction, status: GithubConnectionStatus): string {
  return status.connection === 'expired' || status.connection === 'revoked'
    ? t('githubConnect.ended', 'Your GitHub connection ended. Connect again to go on.')
    : t('githubConnect.authorize', 'Connect your GitHub account. There is no token to create.');
}

function repositoriesText(t: TFunction, status: GithubConnectionStatus): string {
  const repo = status.repo ?? '';
  if (status.makePublicUrl) {
    return t('githubConnect.makePublic', {
      defaultValue:
        'The GitHub App is private and belongs to another account, so it cannot reach {{repo}}. Its owner can make it public in its settings.',
      repo,
    });
  }
  if (status.manageUrl) {
    return t('githubConnect.manage', {
      defaultValue:
        'The GitHub App does not reach {{repo}} with your account. Add the repository on GitHub, save, and come back here.',
      repo,
    });
  }
  return t('githubConnect.install', {
    defaultValue: 'The GitHub App does not reach {{repo}} with your account. Choose it on GitHub.',
    repo,
  });
}

function readyText(t: TFunction, status: GithubConnectionStatus): string {
  return status.login && status.connection === 'active'
    ? t('githubConnect.ready', { defaultValue: 'Connected as {{login}}.', login: status.login })
    : t('githubConnect.readyWithToken', 'GitHub is available with your saved token.');
}

/** What each step says. */
const STEP_TEXT: Record<
  GithubConnectionStep,
  (t: TFunction, status: GithubConnectionStatus) => string
> = {
  'create-app': (t) =>
    t(
      'githubConnect.createApp',
      'GitHub opens with everything filled in: confirm it, choose the repositories, and you come back here connected.',
    ),
  'add-client-secret': (t) =>
    t(
      'githubConnect.addClientSecret',
      'The GitHub App of this server needs its client secret before people can connect their account.',
    ),
  'ask-admin': (t) =>
    t(
      'githubConnect.askAdmin',
      'An admin of this server must connect its GitHub App first (Preferences > GitHub).',
    ),
  authorize: authorizeText,
  'choose-repositories': repositoriesText,
  'waiting-approval': (t, status) =>
    t('githubConnect.waitingApproval', {
      defaultValue:
        'You asked for the GitHub App on {{repo}}. An owner of the organization must approve it on GitHub.',
      repo: status.repo ?? '',
    }),
  ready: readyText,
};

/** Start the trip the server chooses for this step. */
function StartButton({
  projectId,
  returnTo,
  label,
}: Omit<GithubStepProps, 'status'> & { label: string }) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    const result = await githubConnectionApi.startGithubConnection({
      projectId,
      returnTo: returnTo ?? currentPage(),
    });
    if (result.isErr()) {
      setBusy(false);
      toastError(result.error);
      return;
    }
    leaveTo(result.value.url);
  };
  return (
    <Button
      size="sm"
      onClick={() => void start()}
      disabled={busy}
      data-testid="github-connect-start"
    >
      {label}
    </Button>
  );
}

function GithubLink({ href, label }: { href: string; label: string }) {
  return (
    <Button
      size="sm"
      data-testid="github-connect-link"
      render={<a href={href} target="_blank" rel="noreferrer" />}
    >
      {label}
    </Button>
  );
}

function ChooseRepositories({ status, ...trip }: GithubStepProps) {
  const { t } = useTranslation();
  const label = t('githubConnect.choose', 'Choose repositories');
  if (status.makePublicUrl) {
    return (
      <GithubLink
        href={status.makePublicUrl}
        label={t('githubConnect.openApp', 'Open the App on GitHub')}
      />
    );
  }
  // GitHub does not return from an existing installation's page: open it beside funny.
  if (status.manageUrl) return <GithubLink href={status.manageUrl} label={label} />;
  return <StartButton {...trip} label={label} />;
}

/** Where an admin adds the App's client secret: Preferences > GitHub, or its field when already there. */
function AddClientSecret({ onAddClientSecret }: Pick<GithubStepProps, 'onAddClientSecret'>) {
  const { t } = useTranslation();
  const openPreferences = useUIStore((s) => s.openPreferences);
  if (onAddClientSecret === null) return null;
  if (onAddClientSecret) {
    return (
      <>
        <p className="text-muted-foreground text-xs">
          {t(
            'githubConnect.clientSecretHow',
            'On the App’s page on GitHub, press “Generate a new client secret”, copy it, and paste it below. The private key is saved already.',
          )}
        </p>
        <Button size="sm" onClick={onAddClientSecret} data-testid="github-connect-add-secret">
          {t('githubConnect.addSecret', 'Add client secret')}
        </Button>
      </>
    );
  }
  return (
    <Button
      size="sm"
      onClick={() => openPreferences('github')}
      data-testid="github-connect-open-settings"
    >
      {t('githubConnect.openSettings', 'Open GitHub settings')}
    </Button>
  );
}

function StepAction({ status, projectId, returnTo, onAddClientSecret }: GithubStepProps) {
  const { t } = useTranslation();
  const trip = { projectId, returnTo };
  switch (status.step) {
    case 'create-app':
      return <CreateAppStep {...trip} />;
    case 'add-client-secret':
      return <AddClientSecret onAddClientSecret={onAddClientSecret} />;
    case 'authorize':
      return <StartButton {...trip} label={t('githubConnect.connect', 'Connect GitHub')} />;
    case 'choose-repositories':
      return <ChooseRepositories status={status} {...trip} />;
    case 'waiting-approval':
      return <StartButton {...trip} label={t('githubConnect.askAgain', 'Ask again')} />;
    case 'ask-admin':
    case 'ready':
      return null;
  }
}

export function GithubStep(props: GithubStepProps) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2" data-testid={`github-step-${props.status.step}`}>
      <p className="text-sm">{STEP_TEXT[props.status.step](t, props.status)}</p>
      <StepAction {...props} />
    </div>
  );
}
