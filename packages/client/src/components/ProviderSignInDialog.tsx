import {
  isSignInOver,
  type AccountProvider,
  type SignInAttempt,
} from '@funny/shared/provider-account';
import { PROVIDER_DESCRIPTORS } from '@funny/shared/provider-descriptors';
import { Copy, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { refreshRunnerProviders } from '@/data/runner/queries';
import { systemApi, type AccountRoute } from '@/lib/api/system';

const POLL_MS = 1500;

/**
 * Signs a provider in on the runner without a terminal (openspec
 * `provider-account-login`). Closing it cancels an attempt still running.
 */
export function ProviderSignInDialog({
  provider,
  target,
  accountName,
  onClose,
}: {
  provider: AccountProvider;
  target: AccountRoute;
  /** A Claude profile's name, when it is not the default account. */
  accountName?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const label = PROVIDER_DESCRIPTORS[provider].label;
  const { attempt, error, submitCode, restart } = useSignInAttempt(provider, target);
  const state = attempt?.state;

  function close() {
    if (state && !isSignInOver(state)) void systemApi.cancelProviderSignIn(provider, target);
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="provider-sign-in-dialog">
        <DialogHeader>
          <DialogTitle>
            {t('providerAccounts.signInTitle', 'Sign in to {{provider}}', {
              provider: accountName ? `${label} (${accountName})` : label,
            })}
          </DialogTitle>
          <DialogDescription>
            {t('providerAccounts.signInDescription', 'The session is saved on your runner.')}
          </DialogDescription>
        </DialogHeader>

        <AttemptBody attempt={attempt} error={error} onSubmitCode={submitCode} />
        <AttemptActions state={state} error={error} onRetry={restart} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

/** What the attempt is doing, what it asks of the user, and why it failed. */
function AttemptBody({
  attempt,
  error,
  onSubmitCode,
}: {
  attempt: SignInAttempt | null;
  error: string | null;
  onSubmitCode: (code: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const state = attempt?.state ?? 'starting';
  const failure = error || attempt?.error;
  return (
    <>
      {!error && (state === 'starting' || state === 'verifying') && (
        <p role="status" className="flex items-center gap-2 text-sm">
          <Spinner />
          {state === 'verifying'
            ? t('providerAccounts.verifying', 'Checking the code…')
            : t('providerAccounts.starting', 'Starting the sign-in…')}
        </p>
      )}
      {state === 'awaiting_user' && attempt?.url && (
        <SignInPrompt attempt={attempt} url={attempt.url} onSubmitCode={onSubmitCode} />
      )}
      {state === 'succeeded' && (
        <p role="status" className="text-sm" data-testid="provider-sign-in-success">
          {t('providerAccounts.signedInDone', 'Signed in.')}
        </p>
      )}
      {failure && (
        <p role="alert" className="text-destructive text-sm" data-testid="provider-sign-in-error">
          {failure}
        </p>
      )}
    </>
  );
}

function AttemptActions({
  state,
  error,
  onRetry,
  onClose,
}: {
  state: SignInAttempt['state'] | undefined;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const done = state === 'succeeded';
  return (
    <div className="flex justify-end gap-2">
      {(error || state === 'failed' || state === 'expired') && (
        <Button variant="outline" onClick={onRetry} data-testid="provider-sign-in-retry">
          {t('providerAccounts.retry', 'Start again')}
        </Button>
      )}
      <Button
        variant={done ? 'default' : 'outline'}
        onClick={onClose}
        data-testid="provider-sign-in-close"
      >
        {done ? t('providerAccounts.done', 'Done') : t('common.cancel', 'Cancel')}
      </Button>
    </div>
  );
}

/** One attempt on the runner: started on mount, polled until it is over. */
function useSignInAttempt(provider: AccountProvider, { profileId, projectId }: AccountRoute) {
  const [attempt, setAttempt] = useState<SignInAttempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const target = { profileId, projectId };
    async function poll() {
      const result = await systemApi.providerSignIn(provider, target);
      if (stopped) return;
      if (result.isErr()) {
        setError(result.error.message);
        return;
      }
      const next = result.value.attempt;
      if (!next) {
        setError('The sign-in was lost. The runner may have restarted.');
        return;
      }
      setAttempt(next);
      if (next.state === 'succeeded') void refreshRunnerProviders();
      if (!isSignInOver(next.state)) timer = setTimeout(poll, POLL_MS);
    }
    async function start() {
      const result = await systemApi.startProviderSignIn(provider, target);
      if (stopped) return;
      if (result.isErr()) {
        setError(result.error.message);
        return;
      }
      setAttempt(result.value);
      void poll();
    }
    void start();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [provider, profileId, projectId, run]);

  return {
    attempt,
    error,
    async submitCode(code: string) {
      const result = await systemApi.submitProviderSignInCode(provider, code, {
        profileId,
        projectId,
      });
      if (result.isErr()) toast.error(result.error.message);
      else setAttempt(result.value);
    },
    restart() {
      setAttempt(null);
      setError(null);
      setRun((value) => value + 1);
    },
  };
}

/** The link to open, and the code to enter there or the field for the one it gives back. */
function SignInPrompt({
  attempt,
  url,
  onSubmitCode,
}: {
  attempt: SignInAttempt;
  url: string;
  onSubmitCode: (code: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const copy = (value: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast.success(t('providerAccounts.copied', 'Copied')),
      () => toast.error(t('providerAccounts.copyFailed', 'Could not copy')),
    );

  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-2">
        <Button
          render={<a href={url} target="_blank" rel="noreferrer noopener" />}
          data-testid="provider-sign-in-open"
        >
          <ExternalLink className="icon-base" />
          {t('providerAccounts.openPage', 'Open the sign-in page')}
        </Button>
        <TooltipIconButton
          tooltip={t('providerAccounts.copyLink', 'Copy link')}
          onClick={() => copy(url)}
          data-testid="provider-sign-in-copy-link"
        >
          <Copy className="icon-base" />
        </TooltipIconButton>
      </div>
      {attempt.userCode && (
        <>
          <p>{t('providerAccounts.enterCode', 'Enter this code on that page:')}</p>
          <div className="flex items-center gap-2">
            <code className="text-lg font-semibold" data-testid="provider-sign-in-code">
              {attempt.userCode}
            </code>
            <TooltipIconButton
              tooltip={t('providerAccounts.copyCode', 'Copy code')}
              onClick={() => copy(attempt.userCode!)}
              data-testid="provider-sign-in-copy-code"
            >
              <Copy className="icon-base" />
            </TooltipIconButton>
          </div>
        </>
      )}
      {attempt.needsCode && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmitCode(code);
          }}
        >
          <label htmlFor="provider-sign-in-returned-code" className="block">
            {t('providerAccounts.pasteCode', 'Then paste the code the page gives you:')}
          </label>
          <div className="flex gap-2">
            <Input
              id="provider-sign-in-returned-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              data-testid="provider-sign-in-returned-code"
            />
            <Button type="submit" disabled={!code.trim()} data-testid="provider-sign-in-submit">
              {t('providerAccounts.submit', 'Submit')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
